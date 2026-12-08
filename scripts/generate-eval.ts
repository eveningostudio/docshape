/**
 * Renders the synthetic eval documents from the ground truth in eval-cases.ts.
 *
 *   node scripts/generate-eval.ts
 *
 * Writes eval/documents/*, eval/expected/*.json and eval/manifest.json.
 * The output is committed, so the eval does not depend on fonts or library
 * versions of the machine that runs it.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import {
  cases,
  type Address,
  type EvalCase,
  type Lang,
  type Line,
  type Party,
  type VatRow,
} from './eval-cases.ts';

const OUT = join(import.meta.dirname, '..', 'eval');

/** Every field any case uses, typed loosely: the schemas themselves validate the data in tests. */
interface Fields {
  documentType?: 'invoice' | 'credit_note';
  number: string | null;
  issueDate: string;
  date: string;
  dueDate: string | null;
  validUntil: string | null;
  documentTypeCode: string | null;
  sdiRecipientCode: string | null;
  pec: string | null;
  subject: string | null;
  seller: Party;
  buyer: Party;
  sender: Party;
  recipient: Party;
  lines: Line[];
  vatBreakdown: VatRow[];
  totals: { net: number; vat: number; gross: number; amountDue: number | null };
  withholdingTax: { rate: number; amount: number } | null;
  splitPayment: boolean;
  stampDuty: number | null;
  payment: {
    method: string | null;
    iban: string | null;
    terms: string | null;
  } | null;
  conditions: string | null;
  notes: string | null;
  deliveryAddress: Address | null;
  transportReason: string | null;
  transportBy: 'sender' | 'recipient' | 'carrier' | null;
  carrier: string | null;
  transportStart: string;
  packages: number;
  grossWeightKg: number;
  goodsAppearance: string | null;
  orderReference: string | null;
  items: Array<{
    code: string | null;
    description: string;
    quantity: number | null;
    unit: string | null;
    amount: number;
  }>;
  merchant: { name: string; vatId: string; address: string };
  time: string;
  receiptNumber: string;
  total: number;
  vatTotal: number | null;
}

const fields = (c: EvalCase): Fields => c.expected as unknown as Fields;

// ---------- formatting ----------

const money = (value: number, lang: Lang): string =>
  new Intl.NumberFormat(
    lang === 'en'
      ? 'en-IE'
      : lang === 'de'
        ? 'de-DE'
        : lang === 'fr'
          ? 'fr-FR'
          : 'it-IT',
    {
      minimumFractionDigits: 2,
      maximumFractionDigits: 3,
    },
  )
    .format(value)
    .replace(/ | /g, ' ');

const qty = (value: number | null, lang: Lang): string =>
  value === null
    ? ''
    : new Intl.NumberFormat(
        lang === 'en' ? 'en-IE' : `${lang}-${lang.toUpperCase()}`,
      ).format(value);

function date(iso: string, lang: Lang): string {
  const [y, m, d] = iso.split('-');
  if (lang === 'en') {
    return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  }
  if (lang === 'de') return `${d}.${m}.${y}`;
  return `${d}/${m}/${y}`;
}

const spacedIban = (iban: string): string =>
  iban.replace(/(.{4})/g, '$1 ').trim();

const addressLines = (a: Address | null): string[] => {
  if (!a) return [];
  const city = [a.postalCode, a.city, a.province ? `(${a.province})` : null]
    .filter(Boolean)
    .join(' ');
  const country =
    a.country === 'IT'
      ? null
      : { DE: 'Deutschland', IE: 'Ireland', FR: 'France' }[a.country ?? ''];
  return [a.street ?? '', city, ...(country ? [country] : [])];
};

const LABELS = {
  it: {
    invoice: 'FATTURA',
    credit_note: 'NOTA DI CREDITO',
    quote: 'PREVENTIVO',
    number: 'Numero',
    date: 'Data',
    due: 'Scadenza',
    to: 'Spett.le',
    vat: 'P.IVA',
    taxCode: 'C.F.',
    desc: 'Descrizione',
    qty: 'Q.tà',
    unit: 'U.M.',
    price: 'Prezzo',
    discount: 'Sconto',
    vatRate: 'IVA %',
    amount: 'Importo',
    summary: 'Riepilogo IVA',
    taxable: 'Imponibile',
    vatAmount: 'Imposta',
    net: 'Totale imponibile',
    totalVat: 'Totale IVA',
    gross: 'Totale documento',
    due2: 'Netto a pagare',
    method: 'Modalità di pagamento',
    terms: 'Termini',
    validUntil: 'Valido fino al',
    subject: 'Oggetto',
    conditions: 'Condizioni',
  },
  en: {
    invoice: 'INVOICE',
    credit_note: 'CREDIT NOTE',
    quote: 'QUOTE',
    number: 'Invoice no.',
    date: 'Date',
    due: 'Due date',
    to: 'Bill to',
    vat: 'VAT no.',
    taxCode: 'Tax code',
    desc: 'Description',
    qty: 'Qty',
    unit: 'Unit',
    price: 'Unit price',
    discount: 'Discount',
    vatRate: 'VAT %',
    amount: 'Amount',
    summary: 'VAT summary',
    taxable: 'Taxable',
    vatAmount: 'VAT',
    net: 'Subtotal',
    totalVat: 'VAT total',
    gross: 'Total',
    due2: 'Amount due',
    method: 'Payment method',
    terms: 'Terms',
    validUntil: 'Valid until',
    subject: 'Subject',
    conditions: 'Conditions',
  },
  de: {
    invoice: 'RECHNUNG',
    credit_note: 'GUTSCHRIFT',
    quote: 'ANGEBOT',
    number: 'Rechnungsnr.',
    date: 'Datum',
    due: 'Fällig am',
    to: 'Rechnungsempfänger',
    vat: 'USt-IdNr.',
    taxCode: 'Steuernr.',
    desc: 'Beschreibung',
    qty: 'Menge',
    unit: 'Einheit',
    price: 'Einzelpreis',
    discount: 'Rabatt',
    vatRate: 'USt %',
    amount: 'Betrag',
    summary: 'Umsatzsteuer',
    taxable: 'Netto',
    vatAmount: 'USt',
    net: 'Nettobetrag',
    totalVat: 'Umsatzsteuer',
    gross: 'Gesamtbetrag',
    due2: 'Zahlbetrag',
    method: 'Zahlungsart',
    terms: 'Zahlungsziel',
    validUntil: 'Gültig bis',
    subject: 'Betreff',
    conditions: 'Bedingungen',
  },
  fr: {
    invoice: 'FACTURE',
    credit_note: 'AVOIR',
    quote: 'DEVIS',
    number: 'N°',
    date: 'Date',
    due: 'Échéance',
    to: 'Client',
    vat: 'N° TVA',
    taxCode: 'SIREN',
    desc: 'Désignation',
    qty: 'Qté',
    unit: 'Unité',
    price: 'Prix unitaire HT',
    discount: 'Remise',
    vatRate: 'TVA %',
    amount: 'Montant HT',
    summary: 'Récapitulatif TVA',
    taxable: 'Base HT',
    vatAmount: 'TVA',
    net: 'Total HT',
    totalVat: 'Total TVA',
    gross: 'Total TTC',
    due2: 'Net à payer',
    method: 'Mode de paiement',
    terms: 'Conditions',
    validUntil: "Valable jusqu'au",
    subject: 'Objet',
    conditions: 'Conditions',
  },
} as const;

// ---------- PDF ----------

function pdfBuffer(draw: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // Fixed dates keep the generated files byte-for-byte reproducible.
    const doc = new PDFDocument({
      size: 'A4',
      margin: 40,
      info: {
        Title: 'docshape eval document',
        CreationDate: new Date('2026-01-01'),
        ModDate: new Date('2026-01-01'),
      },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    draw(doc);
    doc.end();
  });
}

function partyBlock(
  doc: PDFKit.PDFDocument,
  party: Party,
  x: number,
  y: number,
  lang: Lang,
  heading?: string,
): void {
  const L = LABELS[lang];
  let cy = y;
  if (heading) {
    doc.font('Helvetica').fontSize(8).fillColor('#666').text(heading, x, cy);
    cy += 12;
  }
  doc
    .font('Helvetica-Bold')
    .fontSize(11)
    .fillColor('#000')
    .text(party.name, x, cy, { width: 250 });
  cy += 15;
  doc.font('Helvetica').fontSize(9);
  for (const text of addressLines(party.address)) {
    doc.text(text, x, cy, { width: 250 });
    cy += 12;
  }
  const ids = [
    party.vatId ? `${L.vat} ${party.vatId}` : null,
    party.taxCode && party.taxCode !== party.vatId?.slice(2)
      ? `${L.taxCode} ${party.taxCode}`
      : null,
  ];
  if (party.taxCode && party.taxCode === party.vatId?.slice(2))
    ids[0] = `${L.vat} / ${L.taxCode} ${party.vatId}`;
  for (const text of ids.filter(Boolean)) {
    doc.text(text as string, x, cy);
    cy += 12;
  }
  if (party.email) doc.text(party.email, x, cy);
}

function linesTable(
  doc: PDFKit.PDFDocument,
  lines: Line[],
  lang: Lang,
  y: number,
): number {
  const L = LABELS[lang];
  const cols = [
    { label: L.desc, x: 40, w: 205, align: 'left' as const },
    { label: L.qty, x: 245, w: 45, align: 'right' as const },
    { label: L.unit, x: 292, w: 35, align: 'center' as const },
    { label: L.price, x: 327, w: 65, align: 'right' as const },
    { label: L.discount, x: 392, w: 45, align: 'right' as const },
    { label: L.vatRate, x: 437, w: 40, align: 'right' as const },
    { label: L.amount, x: 477, w: 78, align: 'right' as const },
  ];
  doc.rect(40, y, 515, 18).fill('#eeeeee').fillColor('#000');
  doc.font('Helvetica-Bold').fontSize(8);
  for (const c of cols)
    doc.text(c.label, c.x + 2, y + 5, { width: c.w - 4, align: c.align });
  let cy = y + 24;
  doc.font('Helvetica').fontSize(9);
  for (const line of lines) {
    const cells = [
      line.description,
      qty(line.quantity, lang),
      line.unit ?? '',
      line.unitPrice === null ? '' : money(line.unitPrice, lang),
      line.discountPercent === null ? '' : `${line.discountPercent}%`,
      line.vatRate === null ? '' : String(line.vatRate),
      money(line.amount, lang),
    ];
    const height = doc.heightOfString(line.description, {
      width: cols[0]!.w - 4,
    });
    cols.forEach((c, i) =>
      doc.text(cells[i]!, c.x + 2, cy, { width: c.w - 4, align: c.align }),
    );
    cy += Math.max(14, height + 4);
  }
  doc.moveTo(40, cy).lineTo(555, cy).strokeColor('#999').stroke();
  return cy + 10;
}

function vatSummary(
  doc: PDFKit.PDFDocument,
  rows: VatRow[],
  lang: Lang,
  y: number,
): number {
  const L = LABELS[lang];
  doc.font('Helvetica-Bold').fontSize(8).text(L.summary, 40, y);
  let cy = y + 12;
  doc.font('Helvetica').fontSize(8);
  doc
    .text(`${L.vatRate}`, 40, cy)
    .text(L.taxable, 90, cy, { width: 70, align: 'right' })
    .text(L.vatAmount, 165, cy, { width: 60, align: 'right' });
  cy += 11;
  for (const row of rows) {
    doc.text(String(row.rate), 40, cy);
    doc.text(money(row.taxableAmount, lang), 90, cy, {
      width: 70,
      align: 'right',
    });
    doc.text(money(row.vatAmount, lang), 165, cy, {
      width: 60,
      align: 'right',
    });
    if (row.exemptionNote) doc.text(row.exemptionNote, 235, cy, { width: 150 });
    cy += row.exemptionNote ? 24 : 11;
  }
  return cy;
}

function totalsBox(
  doc: PDFKit.PDFDocument,
  rows: Array<[string, string, boolean?]>,
  y: number,
): number {
  let cy = y;
  for (const [label, value, bold] of rows) {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10 : 9);
    doc
      .text(label, 340, cy, { width: 145 })
      .text(value, 485, cy, { width: 70, align: 'right' });
    cy += bold ? 16 : 13;
  }
  return cy;
}

function invoicePdf(c: EvalCase): Promise<Buffer> {
  const e = fields(c);
  const L = LABELS[c.lang];
  const lines = e['lines'] as Line[];
  const totals = e['totals'] as {
    net: number;
    vat: number;
    gross: number;
    amountDue: number | null;
  };
  const isQuote = c.schema === 'quote';
  const cur = c.lang === 'en' ? 'EUR' : '€';
  const m = (n: number): string =>
    c.lang === 'en'
      ? `${cur} ${money(n, c.lang)}`
      : `${money(n, c.lang)} ${cur}`;

  return pdfBuffer((doc) => {
    partyBlock(doc, e['seller'], 40, 40, c.lang);
    const title = isQuote
      ? L.quote
      : L[(e['documentType'] as 'invoice' | 'credit_note') ?? 'invoice'];
    doc
      .font('Helvetica-Bold')
      .fontSize(18)
      .text(title, 330, 40, { width: 225, align: 'right' });
    doc.font('Helvetica').fontSize(9);
    const meta: string[] = [];
    if (e['number']) meta.push(`${L.number} ${e['number'] as string}`);
    meta.push(
      `${L.date} ${date((e['issueDate'] ?? e['date']) as string, c.lang)}`,
    );
    if (e['dueDate'])
      meta.push(`${L.due} ${date(e['dueDate'] as string, c.lang)}`);
    if (e['validUntil'])
      meta.push(`${L.validUntil} ${date(e['validUntil'] as string, c.lang)}`);
    if (e['documentTypeCode'])
      meta.push(`Tipo documento ${e['documentTypeCode'] as string}`);
    meta.forEach((text, i) =>
      doc.text(text, 330, 66 + i * 12, { width: 225, align: 'right' }),
    );

    partyBlock(doc, e['buyer'], 330, 140, c.lang, L.to);
    let y = 225;
    if (e['sdiRecipientCode']) {
      doc
        .font('Helvetica')
        .fontSize(8)
        .text(
          `Codice destinatario SDI: ${e['sdiRecipientCode'] as string}`,
          330,
          y,
        );
      y += 11;
    }
    if (e['pec']) {
      doc
        .font('Helvetica')
        .fontSize(8)
        .text(`PEC: ${e['pec'] as string}`, 330, y);
      y += 11;
    }
    if (e['subject']) {
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .text(`${L.subject}: ${e['subject'] as string}`, 40, y + 6);
      y += 20;
    }

    y = linesTable(doc, lines, c.lang, Math.max(y + 12, 250));
    const summaryEnd = vatSummary(doc, e['vatBreakdown'], c.lang, y);
    const rows: Array<[string, string, boolean?]> = [
      [L.net, m(totals.net)],
      [L.totalVat, m(totals.vat)],
      [L.gross, m(totals.gross), true],
    ];
    const withholding = e['withholdingTax'] as
      { rate: number; amount: number } | null | undefined;
    if (withholding)
      rows.push([
        `Ritenuta d'acconto ${withholding.rate}%`,
        `- ${m(withholding.amount)}`,
      ]);
    if (e['splitPayment'])
      rows.push(['IVA in scissione dei pagamenti', `- ${m(totals.vat)}`]);
    if (e['stampDuty'])
      rows.push(['Imposta di bollo', m(e['stampDuty'] as number)]);
    if (totals.amountDue !== null)
      rows.push([L.due2, m(totals.amountDue), true]);
    y = Math.max(summaryEnd, totalsBox(doc, rows, y)) + 16;

    const note = e['notes'] as string | null;
    if (note) {
      doc.font('Helvetica').fontSize(8).text(note, 40, y);
      y += 14;
    }
    const payment = e['payment'] as {
      method: string | null;
      iban: string | null;
      terms: string | null;
    } | null;
    if (payment) {
      doc.font('Helvetica').fontSize(9);
      if (payment.method)
        doc.text(`${L.method}: ${payment.method}`, 40, (y += 4));
      if (payment.iban)
        doc.text(`IBAN: ${spacedIban(payment.iban)}`, 40, (y += 13));
      if (payment.terms)
        doc.text(`${L.terms}: ${payment.terms}`, 40, (y += 13));
      y += 13;
    }
    if (e['conditions']) {
      doc
        .font('Helvetica')
        .fontSize(9)
        .text(`${L.conditions}: ${e['conditions'] as string}`, 40, y + 8, {
          width: 515,
        });
    }
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor('#888')
      .text(
        'Synthetic document for the docshape eval set. Fictional data.',
        40,
        770,
        {
          width: 515,
          align: 'center',
        },
      );
  });
}

function ddtPdf(c: EvalCase): Promise<Buffer> {
  const e = fields(c);
  return pdfBuffer((doc) => {
    partyBlock(doc, e['sender'], 40, 40, 'it', 'Mittente');
    doc
      .font('Helvetica-Bold')
      .fontSize(14)
      .text('DOCUMENTO DI TRASPORTO', 300, 40, { width: 255, align: 'right' });
    doc
      .font('Helvetica')
      .fontSize(8)
      .text('(D.P.R. 472/96)', 300, 58, { width: 255, align: 'right' });
    doc
      .fontSize(9)
      .text(
        `N. ${e['number'] as string} del ${date(e['date'] as string, 'it')}`,
        300,
        72,
        { width: 255, align: 'right' },
      );
    partyBlock(doc, e['recipient'], 40, 140, 'it', 'Destinatario');
    const dest = e['deliveryAddress'] as Address | null;
    if (dest) {
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor('#666')
        .text('Luogo di destinazione', 330, 140);
      doc.fillColor('#000').fontSize(9);
      addressLines(dest).forEach((text, i) =>
        doc.text(text, 330, 152 + i * 12),
      );
    }
    const start = e['transportStart'] as string;
    const [d, t] = start.split('T');
    const by =
      { sender: 'Mittente', recipient: 'Destinatario', carrier: 'Vettore' }[
        e['transportBy'] as string
      ] ?? '';
    const info: Array<[string, string]> = [
      ['Causale del trasporto', e['transportReason'] ?? ''],
      ['Trasporto a cura del', by],
      ['Vettore', (e['carrier'] as string | null) ?? ''],
      ['Inizio trasporto', `${date(d!, 'it')}${t ? ` ore ${t}` : ''}`],
      ['Numero colli', String(e['packages'])],
      ['Peso lordo (kg)', money(e['grossWeightKg'] as number, 'it')],
      ['Aspetto esteriore dei beni', e['goodsAppearance'] ?? ''],
      ['Vs. ordine', (e['orderReference'] as string | null) ?? ''],
    ];
    let y = 245;
    info.forEach(([label, value], i) => {
      const x = i % 2 === 0 ? 40 : 300;
      doc.font('Helvetica').fontSize(7).fillColor('#666').text(label, x, y);
      doc
        .fontSize(9)
        .fillColor('#000')
        .text(value, x, y + 9);
      if (i % 2 === 1) y += 26;
    });
    y += 10;
    doc.rect(40, y, 515, 18).fill('#eeeeee').fillColor('#000');
    doc
      .font('Helvetica-Bold')
      .fontSize(8)
      .text('Codice', 44, y + 5)
      .text('Descrizione', 120, y + 5)
      .text('U.M.', 430, y + 5)
      .text('Quantità', 480, y + 5, { width: 70, align: 'right' });
    y += 24;
    doc.font('Helvetica').fontSize(9);
    for (const item of e['items'] as Array<{
      code: string | null;
      description: string;
      quantity: number;
      unit: string | null;
    }>) {
      doc
        .text(item.code ?? '', 44, y)
        .text(item.description, 120, y, { width: 300 })
        .text(item.unit ?? '', 430, y)
        .text(qty(item.quantity, 'it'), 480, y, { width: 70, align: 'right' });
      y += 15;
    }
    y += 30;
    doc
      .fontSize(8)
      .text('Firma mittente ____________________', 40, y)
      .text('Firma vettore ____________________', 220, y)
      .text('Firma destinatario ____________________', 390, y);
    doc
      .fontSize(7)
      .fillColor('#888')
      .text(
        'Synthetic document for the docshape eval set. Fictional data.',
        40,
        770,
        { width: 515, align: 'center' },
      );
  });
}

// ---------- images ----------

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function svgText(
  lines: Array<{
    text: string;
    x: number;
    y: number;
    size?: number;
    bold?: boolean;
    anchor?: string;
  }>,
  width: number,
  height: number,
  font: string,
): Buffer {
  const body = lines
    .map(
      (l) =>
        `<text x="${l.x}" y="${l.y}" font-family="${font}" font-size="${l.size ?? 22}" font-weight="${l.bold ? 'bold' : 'normal'}" text-anchor="${l.anchor ?? 'start'}">${escapeXml(l.text)}</text>`,
    )
    .join('\n');
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fbfaf6"/>${body}</svg>`,
  );
}

/** Gaussian noise from a seeded generator, so the images are reproducible. */
async function noise(
  width: number,
  height: number,
  sigma: number,
  seed = 1,
): Promise<Buffer> {
  // mulberry32
  let state = seed >>> 0;
  const random = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const data = Buffer.alloc(width * height * 3);
  for (let i = 0; i < data.length; i++) {
    // Box-Muller
    const g =
      Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    data[i] = Math.max(0, Math.min(255, Math.round(128 + g * sigma)));
  }
  return sharp(data, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}

async function invoiceScan(c: EvalCase): Promise<Buffer> {
  const e = fields(c);
  const seller = e['seller'] as Party;
  const buyer = e['buyer'] as Party;
  const lines = e['lines'] as Line[];
  const totals = e['totals'] as { net: number; vat: number; gross: number };
  const t: Parameters<typeof svgText>[0] = [
    { text: seller.name, x: 60, y: 80, size: 30, bold: true },
    ...addressLines(seller.address).map((text, i) => ({
      text,
      x: 60,
      y: 115 + i * 26,
    })),
    { text: `P.IVA e C.F. ${seller.vatId ?? ''}`, x: 60, y: 175 },
    {
      text: `FATTURA N. ${e['number'] as string}`,
      x: 1180,
      y: 80,
      size: 30,
      bold: true,
      anchor: 'end',
    },
    {
      text: `del ${date(e['issueDate'] as string, 'it')}`,
      x: 1180,
      y: 115,
      anchor: 'end',
    },
    { text: 'Spett.le', x: 700, y: 240, size: 18 },
    { text: buyer.name, x: 700, y: 270, bold: true },
    ...addressLines(buyer.address).map((text, i) => ({
      text,
      x: 700,
      y: 298 + i * 26,
    })),
    { text: `P.IVA e C.F. ${buyer.vatId ?? ''}`, x: 700, y: 350 },
    { text: 'Descrizione', x: 60, y: 440, bold: true },
    { text: 'Q.tà', x: 640, y: 440, bold: true, anchor: 'end' },
    { text: 'U.M.', x: 700, y: 440, bold: true },
    { text: 'Prezzo', x: 900, y: 440, bold: true, anchor: 'end' },
    { text: 'IVA', x: 980, y: 440, bold: true, anchor: 'end' },
    { text: 'Importo', x: 1180, y: 440, bold: true, anchor: 'end' },
    ...lines.flatMap((l, i) => [
      { text: l.description, x: 60, y: 490 + i * 36 },
      { text: qty(l.quantity, 'it'), x: 640, y: 490 + i * 36, anchor: 'end' },
      { text: l.unit ?? '', x: 700, y: 490 + i * 36 },
      {
        text: l.unitPrice === null ? '' : money(l.unitPrice, 'it'),
        x: 900,
        y: 490 + i * 36,
        anchor: 'end',
      },
      { text: `${l.vatRate ?? ''}%`, x: 980, y: 490 + i * 36, anchor: 'end' },
      { text: money(l.amount, 'it'), x: 1180, y: 490 + i * 36, anchor: 'end' },
    ]),
    { text: 'Imponibile', x: 820, y: 700 },
    { text: `€ ${money(totals.net, 'it')}`, x: 1180, y: 700, anchor: 'end' },
    { text: 'IVA 22%', x: 820, y: 736 },
    { text: `€ ${money(totals.vat, 'it')}`, x: 1180, y: 736, anchor: 'end' },
    { text: 'TOTALE FATTURA', x: 820, y: 780, bold: true },
    {
      text: `€ ${money(totals.gross, 'it')}`,
      x: 1180,
      y: 780,
      bold: true,
      anchor: 'end',
    },
    {
      text: 'Documento sintetico per il set di valutazione docshape. Dati di fantasia.',
      x: 620,
      y: 1640,
      size: 14,
      anchor: 'middle',
    },
  ];
  const width = 1240;
  const height = 1754;
  const page = await sharp(svgText(t, width, height, 'Times New Roman'))
    .png()
    .toBuffer();
  return sharp(page)
    .composite([{ input: await noise(width, height, 18), blend: 'soft-light' }])
    .rotate(-1.4, { background: '#d9d9d6' })
    .greyscale()
    .blur(0.5)
    .png({ compressionLevel: 9, palette: true, colours: 32 })
    .toBuffer();
}

async function receiptPhoto(c: EvalCase): Promise<Buffer> {
  const e = fields(c);
  const merchant = e['merchant'] as {
    name: string;
    vatId: string;
    address: string;
  };
  const items = e['items'] as Array<{
    description: string;
    quantity: number | null;
    amount: number;
  }>;
  const [street, city] = merchant.address.split(', ');
  const t: Parameters<typeof svgText>[0] = [
    {
      text: merchant.name.toUpperCase(),
      x: 260,
      y: 70,
      size: 26,
      bold: true,
      anchor: 'middle',
    },
    { text: street ?? '', x: 260, y: 104, anchor: 'middle' },
    { text: city ?? '', x: 260, y: 132, anchor: 'middle' },
    { text: `P.IVA ${merchant.vatId}`, x: 260, y: 160, anchor: 'middle' },
    {
      text: 'DOCUMENTO COMMERCIALE',
      x: 260,
      y: 214,
      bold: true,
      anchor: 'middle',
    },
    { text: 'di vendita o prestazione', x: 260, y: 240, anchor: 'middle' },
    { text: 'DESCRIZIONE', x: 30, y: 290 },
    { text: 'IVA  PREZZO(€)', x: 490, y: 290, anchor: 'end' },
    ...items.map((item, i) => ({
      text: `${item.quantity && item.quantity > 1 ? `${item.quantity} x ` : ''}${item.description}`,
      x: 30,
      y: 330 + i * 34,
    })),
    ...items.map((item, i) => ({
      text: `10%   ${money(item.amount, 'it')}`,
      x: 490,
      y: 330 + i * 34,
      anchor: 'end',
    })),
    { text: 'TOTALE COMPLESSIVO', x: 30, y: 470, size: 26, bold: true },
    {
      text: money(e['total'] as number, 'it'),
      x: 490,
      y: 470,
      size: 26,
      bold: true,
      anchor: 'end',
    },
    { text: 'di cui IVA', x: 30, y: 504 },
    {
      text: money(e['vatTotal'] as number, 'it'),
      x: 490,
      y: 504,
      anchor: 'end',
    },
    { text: 'Pagamento elettronico', x: 30, y: 540 },
    { text: money(e['total'] as number, 'it'), x: 490, y: 540, anchor: 'end' },
    {
      text: `${date(e['date'] as string, 'it')} ${e['time'] as string}`,
      x: 30,
      y: 600,
    },
    {
      text: `DOC.N. ${e['receiptNumber'] as string}`,
      x: 490,
      y: 600,
      anchor: 'end',
    },
    { text: 'RT 99MEX012345', x: 260, y: 640, size: 18, anchor: 'middle' },
    { text: 'GRAZIE E ARRIVEDERCI', x: 260, y: 690, anchor: 'middle' },
    {
      text: 'Scontrino sintetico, dati di fantasia',
      x: 260,
      y: 740,
      size: 14,
      anchor: 'middle',
    },
  ];
  const width = 520;
  const height = 780;
  const paper = await sharp(svgText(t, width, height, 'Courier New'))
    .png()
    .toBuffer();
  const tilted = await sharp(paper)
    .composite([{ input: await noise(width, height, 25), blend: 'soft-light' }])
    .rotate(4.5, { background: '#6b5a48' })
    .blur(0.9)
    .toBuffer();
  const meta = await sharp(tilted).metadata();
  // A darker gradient across the photo imitates uneven light.
  const shade = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${meta.width}" height="${meta.height}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.35"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`,
  );
  return sharp(tilted)
    .composite([{ input: shade }])
    .jpeg({ quality: 72 })
    .toBuffer();
}

function receiptText(c: EvalCase): Buffer {
  const e = fields(c);
  const merchant = e['merchant'] as {
    name: string;
    vatId: string;
    address: string;
  };
  const items = e['items'] as Array<{
    description: string;
    quantity: number | null;
    amount: number;
  }>;
  const row = (left: string, right: string): string =>
    `${left.padEnd(34)}${right.padStart(10)}`;
  const text = [
    'Da: Farmacia San Marco <scontrini@farmaciasanmarco.example>',
    'Oggetto: Il tuo scontrino digitale',
    '',
    merchant.name.toUpperCase(),
    merchant.address,
    `P.IVA ${merchant.vatId}`,
    '',
    'DOCUMENTO COMMERCIALE di vendita o prestazione',
    '-'.repeat(44),
    ...items.map((item) =>
      row(
        `${item.quantity && item.quantity > 1 ? `${item.quantity} x ` : ''}${item.description}`,
        money(item.amount, 'it'),
      ),
    ),
    '-'.repeat(44),
    row('TOTALE COMPLESSIVO', money(e['total'] as number, 'it')),
    row('Pagamento contante', money(e['total'] as number, 'it')),
    '',
    `${date(e['date'] as string, 'it')} ${e['time'] as string}   DOC.N. ${e['receiptNumber'] as string}`,
    '',
    '(Scontrino sintetico per il set di valutazione docshape: dati di fantasia.)',
    '',
  ].join('\n');
  return Buffer.from(text, 'utf8');
}

// ---------- main ----------

async function render(c: EvalCase): Promise<Buffer> {
  switch (c.render) {
    case 'invoice-pdf':
    case 'quote-pdf':
      return invoicePdf(c);
    case 'ddt-pdf':
      return ddtPdf(c);
    case 'invoice-scan':
      return invoiceScan(c);
    case 'receipt-photo':
      return receiptPhoto(c);
    case 'receipt-text':
      return receiptText(c);
  }
}

await mkdir(join(OUT, 'documents'), { recursive: true });
await mkdir(join(OUT, 'expected'), { recursive: true });
const manifest = { cases: [] as Array<Record<string, string>> };
for (const c of cases) {
  const file = `documents/${c.id}.${c.format}`;
  const expected = `expected/${c.id}.json`;
  await writeFile(join(OUT, file), await render(c));
  await writeFile(
    join(OUT, expected),
    `${JSON.stringify(c.expected, null, 2)}\n`,
  );
  manifest.cases.push({
    id: c.id,
    file,
    schema: c.schema,
    expected,
    notes: c.notes,
  });
  console.log(`wrote ${file}`);
}
await writeFile(
  join(OUT, 'manifest.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
);

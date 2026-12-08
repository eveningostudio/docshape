/**
 * Ground truth for the eval set. Every company, person, number and amount is
 * fictional; VAT numbers only have valid check digits. `generate-eval.ts`
 * renders each case into a document and writes this data as expected JSON.
 */

export type Lang = 'it' | 'en' | 'de' | 'fr';

export interface Address {
  street: string | null;
  postalCode: string | null;
  city: string | null;
  province: string | null;
  country: string | null;
}

export interface Party {
  name: string;
  vatId: string | null;
  address: Address | null;
  email: string | null;
  taxCode?: string | null;
}

export interface Line {
  description: string;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  discountPercent: number | null;
  vatRate: number | null;
  amount: number;
}

export interface VatRow {
  rate: number;
  taxableAmount: number;
  vatAmount: number;
  exemptionNote: string | null;
}

export type CaseFormat = 'pdf' | 'png' | 'jpg' | 'txt';

export interface EvalCase {
  id: string;
  schema: 'invoice' | 'italian-invoice' | 'delivery-note' | 'receipt' | 'quote';
  lang: Lang;
  format: CaseFormat;
  /** How the document is drawn: a clean PDF, a scanned page, a phone photo, plain text. */
  render:
    | 'invoice-pdf'
    | 'invoice-scan'
    | 'ddt-pdf'
    | 'quote-pdf'
    | 'receipt-photo'
    | 'receipt-text';
  notes: string;
  expected: Record<string, unknown>;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

const it = (
  street: string,
  postalCode: string,
  city: string,
  province: string,
): Address => ({
  street,
  postalCode,
  city,
  province,
  country: 'IT',
});

const abroad = (
  street: string,
  postalCode: string,
  city: string,
  country: string,
): Address => ({
  street,
  postalCode,
  city,
  province: null,
  country,
});

export const parties = {
  rossi: {
    name: 'Rossi Consulting Srl',
    vatId: 'IT01234567897',
    taxCode: '01234567897',
    address: it('Via Larga 12', '20122', 'Milano', 'MI'),
    email: 'amministrazione@rossiconsulting.example',
  },
  bianchi: {
    name: 'Bianchi Arredamenti SpA',
    vatId: 'IT12345678903',
    taxCode: '12345678903',
    address: it('Corso Francia 45', '10138', 'Torino', 'TO'),
    email: null,
  },
  ferri: {
    name: 'Ing. Marco Ferri',
    vatId: 'IT02794150967',
    taxCode: 'FRRMRC80A01A944K',
    address: it('Via Po 3', '40126', 'Bologna', 'BO'),
    email: 'marco.ferri@studioferri.example',
  },
  colombo: {
    name: 'Ferramenta Colombo Srl',
    vatId: 'IT05561370155',
    taxCode: '05561370155',
    address: it('Via Garibaldi 88', '24121', 'Bergamo', 'BG'),
    email: null,
  },
  comune: {
    name: 'Comune di Lago Verde',
    vatId: 'IT08843120752',
    taxCode: '80012340752',
    address: it('Piazza del Municipio 1', '73100', 'Lecce', 'LE'),
    email: null,
  },
  neri: {
    name: 'Giulia Neri',
    vatId: 'IT07312880938',
    taxCode: 'NREGLI92M45L219U',
    address: it('Via dei Mille 21', '10123', 'Torino', 'TO'),
    email: 'giulia@nerigrafica.example',
  },
  gialli: {
    name: 'Tipografia Gialli Snc',
    vatId: 'IT09422611088',
    taxCode: '09422611088',
    address: it('Via Emilia 140', '42124', 'Reggio Emilia', 'RE'),
    email: null,
  },
  hotel: {
    name: 'Hotel Belvedere Srl',
    vatId: 'IT03127450561',
    taxCode: '03127450561',
    address: it('Lungolago Marconi 5', '22100', 'Como', 'CO'),
    email: null,
  },
  agency: {
    name: 'Pixel Bottega Srl',
    vatId: 'IT06984320173',
    taxCode: '06984320173',
    address: it('Via Nazionale 200', '00184', 'Roma', 'RM'),
    email: 'preventivi@pixelbottega.example',
  },
  mueller: {
    name: 'Müller Maschinenbau GmbH',
    vatId: 'DE298114462',
    address: abroad('Industriestraße 8', '70565', 'Stuttgart', 'DE'),
    email: null,
  },
  harbour: {
    name: 'Harbour Software Ltd',
    vatId: 'IE6388047V',
    address: abroad('2 Dock Road', 'D02 X285', 'Dublin 2', 'IE'),
    email: 'billing@harboursoftware.example',
  },
  lumiere: {
    name: 'Atelier Lumière SARL',
    vatId: 'FR40303265045',
    address: abroad('18 rue des Lilas', '69003', 'Lyon', 'FR'),
    email: null,
  },
} satisfies Record<string, Party>;

/** Parties as the generic invoice schema sees them (no taxCode). */
const generic = (party: Party): Party => {
  const { taxCode: _taxCode, ...rest } = party;
  return rest;
};

const line = (
  description: string,
  quantity: number | null,
  unit: string | null,
  unitPrice: number | null,
  vatRate: number | null,
  discountPercent: number | null = null,
): Line => {
  const gross = (quantity ?? 1) * (unitPrice ?? 0);
  return {
    description,
    quantity,
    unit,
    unitPrice,
    discountPercent,
    vatRate,
    amount: round2(gross * (1 - (discountPercent ?? 0) / 100)),
  };
};

/** VAT summary and totals computed from the lines, as an invoicing program would. */
function totalsFor(lines: Line[], exemptionNotes: Record<number, string> = {}) {
  const rates = [...new Set(lines.map((l) => l.vatRate ?? 0))].sort(
    (a, b) => b - a,
  );
  const vatBreakdown: VatRow[] = rates.map((rate) => {
    const taxableAmount = round2(
      lines
        .filter((l) => (l.vatRate ?? 0) === rate)
        .reduce((s, l) => s + l.amount, 0),
    );
    return {
      rate,
      taxableAmount,
      vatAmount: round2((taxableAmount * rate) / 100),
      exemptionNote: exemptionNotes[rate] ?? null,
    };
  });
  const net = round2(vatBreakdown.reduce((s, r) => s + r.taxableAmount, 0));
  const vat = round2(vatBreakdown.reduce((s, r) => s + r.vatAmount, 0));
  return {
    vatBreakdown,
    totals: {
      net,
      vat,
      gross: round2(net + vat),
      amountDue: null as number | null,
    },
  };
}

const italianExtras = {
  documentTypeCode: null as string | null,
  sdiRecipientCode: null as string | null,
  pec: null as string | null,
  withholdingTax: null as { rate: number; amount: number } | null,
  stampDuty: null as number | null,
  splitPayment: false,
};

const FORFETTARIO_NOTE =
  "Operazione senza applicazione dell'IVA ai sensi dell'art. 1, commi 54-89, L. 190/2014";

function invoiceItBasic(): EvalCase {
  const lines = [
    line('Analisi dei processi amministrativi', 16, 'h', 85, 22),
    line('Configurazione gestionale contabile', 1, 'pz', 1200, 22, 10),
    line('Formazione del personale', 6, 'h', 70, 22),
  ];
  return {
    id: 'invoice-it-basic',
    schema: 'italian-invoice',
    lang: 'it',
    format: 'pdf',
    render: 'invoice-pdf',
    notes:
      'Clean digital PDF, one VAT rate, a line discount, SDI code and IBAN.',
    expected: {
      documentType: 'invoice',
      number: 'FPR 128/2026',
      issueDate: '2026-11-14',
      dueDate: '2026-12-14',
      currency: 'EUR',
      seller: parties.rossi,
      buyer: parties.bianchi,
      lines,
      ...totalsFor(lines),
      payment: {
        method: 'Bonifico bancario',
        iban: 'IT60X0542811101000000123456',
        terms: '30 giorni data fattura',
      },
      notes: null,
      ...italianExtras,
      documentTypeCode: 'TD01',
      sdiRecipientCode: 'M5UXCR1',
    },
  };
}

function invoiceItProfessional(): EvalCase {
  const lines = [
    line('Progettazione impianto elettrico', 1, null, 1500, 22),
    line('Sopralluogo tecnico', 2, null, 100, 22),
  ];
  const base = totalsFor(lines);
  const withholding = round2(base.totals.net * 0.2);
  return {
    id: 'invoice-it-professional',
    schema: 'italian-invoice',
    lang: 'it',
    format: 'pdf',
    render: 'invoice-pdf',
    notes:
      "Professional's invoice with ritenuta d'acconto 20%: amount due differs from the total.",
    expected: {
      documentType: 'invoice',
      number: '17',
      issueDate: '2026-10-31',
      dueDate: null,
      currency: 'EUR',
      seller: parties.ferri,
      buyer: parties.bianchi,
      lines,
      ...base,
      totals: {
        ...base.totals,
        amountDue: round2(base.totals.gross - withholding),
      },
      payment: {
        method: 'Bonifico bancario',
        iban: 'IT02L1234512345123456789012',
        terms: null,
      },
      notes: null,
      ...italianExtras,
      pec: 'bianchiarredamenti@pec.example',
      sdiRecipientCode: '0000000',
      withholdingTax: { rate: 20, amount: withholding },
    },
  };
}

function invoiceItSplitPayment(): EvalCase {
  const lines = [
    line('Lampade LED stradali 40W', 24, 'pz', 89.9, 22),
    line('Manuale di manutenzione (stampato)', 2, 'pz', 25, 4),
    line('Trasporto e consegna', 1, null, 60, 22),
  ];
  const base = totalsFor(lines);
  return {
    id: 'invoice-it-split-payment',
    schema: 'italian-invoice',
    lang: 'it',
    format: 'pdf',
    render: 'invoice-pdf',
    notes:
      'Invoice to a public body: split payment (VAT paid by the buyer), two VAT rates, 6-character SDI office code.',
    expected: {
      documentType: 'invoice',
      number: '2026-PA-0009',
      issueDate: '2026-09-22',
      dueDate: '2026-10-22',
      currency: 'EUR',
      seller: parties.colombo,
      buyer: parties.comune,
      lines,
      ...base,
      totals: { ...base.totals, amountDue: base.totals.net },
      payment: {
        method: 'Bonifico bancario',
        iban: 'IT40S0542811101000000654321',
        terms: null,
      },
      notes: 'Scissione dei pagamenti - art. 17-ter DPR 633/72',
      ...italianExtras,
      documentTypeCode: 'TD01',
      sdiRecipientCode: 'UFQ3K7',
      splitPayment: true,
    },
  };
}

function invoiceItForfettario(): EvalCase {
  const lines = [
    line('Progetto logo e immagine coordinata', 1, null, 950, 0),
    line('Biglietti da visita (file di stampa)', 1, null, 120, 0),
  ];
  const base = totalsFor(lines, { 0: FORFETTARIO_NOTE });
  return {
    id: 'invoice-it-forfettario',
    schema: 'italian-invoice',
    lang: 'it',
    format: 'pdf',
    render: 'invoice-pdf',
    notes:
      'Flat-rate regime: no VAT, exemption note, 2 euro stamp duty added to the amount due.',
    expected: {
      documentType: 'invoice',
      number: '5/2026',
      issueDate: '2026-06-03',
      dueDate: null,
      currency: 'EUR',
      seller: parties.neri,
      buyer: parties.rossi,
      lines,
      ...base,
      totals: { ...base.totals, amountDue: round2(base.totals.gross + 2) },
      payment: {
        method: 'Bonifico bancario',
        iban: 'IT33P0306909606100000012345',
        terms: null,
      },
      notes:
        "Imposta di bollo assolta sull'originale per importi superiori a 77,47 euro.",
      ...italianExtras,
      sdiRecipientCode: 'KRRH6B9',
      stampDuty: 2,
    },
  };
}

function invoiceItScan(): EvalCase {
  const lines = [
    line('Volantini A5 fronte/retro', 2000, 'pz', 0.045, 22),
    line('Impaginazione grafica', 1, null, 80, 22),
  ];
  return {
    id: 'invoice-it-scan',
    schema: 'italian-invoice',
    lang: 'it',
    format: 'png',
    render: 'invoice-scan',
    notes:
      'Scanned page: slightly rotated, grey background, noise. No text layer.',
    expected: {
      documentType: 'invoice',
      number: '311',
      issueDate: '2026-03-09',
      dueDate: null,
      currency: 'EUR',
      seller: parties.gialli,
      buyer: { ...parties.rossi, email: null }, // the scan doesn't print it
      lines,
      ...totalsFor(lines),
      payment: null,
      notes: null,
      ...italianExtras,
    },
  };
}

function invoiceDe(): EvalCase {
  const lines = [
    line('Ersatzteilset Fräsmaschine FM-200', 2, 'Stk.', 1340, 0),
    line('Wartung vor Ort (Techniker)', 7.5, 'Std.', 95, 0),
  ];
  return {
    id: 'invoice-de-reverse-charge',
    schema: 'invoice',
    lang: 'de',
    format: 'pdf',
    render: 'invoice-pdf',
    notes:
      'German intra-EU invoice: German number and date formats, reverse charge.',
    expected: {
      documentType: 'invoice',
      number: 'RE-2026-04471',
      issueDate: '2026-11-03',
      dueDate: '2026-12-03',
      currency: 'EUR',
      seller: generic(parties.mueller),
      buyer: generic(parties.bianchi),
      lines,
      ...totalsFor(lines, {
        0: 'Steuerschuldnerschaft des Leistungsempfängers',
      }),
      payment: {
        method: 'Überweisung',
        iban: 'DE89370400440532013000',
        terms: '30 Tage netto',
      },
      notes: null,
    },
  };
}

function invoiceEn(): EvalCase {
  const lines = [
    line('Annual licence, Ledger Pro (10 seats)', 10, null, 240, 0),
    line('Onboarding workshop (remote)', 1, null, 600, 0),
  ];
  return {
    id: 'invoice-en-reverse-charge',
    schema: 'invoice',
    lang: 'en',
    format: 'pdf',
    render: 'invoice-pdf',
    notes:
      'English invoice from Ireland to Italy, written-out dates, reverse charge.',
    expected: {
      documentType: 'invoice',
      number: 'HS-10392',
      issueDate: '2026-11-15',
      dueDate: '2026-11-29',
      currency: 'EUR',
      seller: generic(parties.harbour),
      buyer: generic(parties.rossi),
      lines,
      ...totalsFor(lines, { 0: 'Reverse charge' }),
      payment: {
        method: 'Bank transfer',
        iban: 'IE29AIBK93115212345678',
        terms: 'Net 14',
      },
      notes: null,
    },
  };
}

function creditNoteFr(): EvalCase {
  const lines = [
    line('Retour : suspension Opaline (défaut de finition)', 2, 'u.', 185, 20),
  ];
  return {
    id: 'credit-note-fr',
    schema: 'invoice',
    lang: 'fr',
    format: 'pdf',
    render: 'invoice-pdf',
    notes: 'French credit note (avoir) with French number format.',
    expected: {
      documentType: 'credit_note',
      number: 'AV-2026-031',
      issueDate: '2026-10-08',
      dueDate: null,
      currency: 'EUR',
      seller: generic(parties.lumiere),
      buyer: generic(parties.rossi),
      lines,
      ...totalsFor(lines),
      payment: null,
      notes: null,
    },
  };
}

function ddtOwnTransport(): EvalCase {
  return {
    id: 'ddt-own-transport',
    schema: 'delivery-note',
    lang: 'it',
    format: 'pdf',
    render: 'ddt-pdf',
    notes: 'Delivery note, transport by the sender, packages and weight.',
    expected: {
      number: '842',
      date: '2026-11-20',
      sender: generic(parties.colombo),
      recipient: generic(parties.bianchi),
      deliveryAddress: null,
      transportReason: 'Vendita',
      transportBy: 'sender',
      carrier: null,
      transportStart: '2026-11-20T08:30',
      packages: 3,
      grossWeightKg: 42.5,
      goodsAppearance: 'Cartoni',
      items: [
        {
          code: 'VT-4x40',
          description: 'Viti truciolari 4x40 (conf. 500)',
          quantity: 12,
          unit: 'conf',
        },
        {
          code: 'TS-08',
          description: 'Tasselli nylon 8 mm (conf. 100)',
          quantity: 20,
          unit: 'conf',
        },
        {
          code: 'CR-110',
          description: 'Cerniere a scomparsa 110°',
          quantity: 150,
          unit: 'pz',
        },
        {
          code: null,
          description: 'Colla vinilica 1 kg',
          quantity: 6,
          unit: 'pz',
        },
      ],
      orderReference: 'ORD-5531',
    },
  };
}

function ddtCarrier(): EvalCase {
  return {
    id: 'ddt-carrier',
    schema: 'delivery-note',
    lang: 'it',
    format: 'pdf',
    render: 'ddt-pdf',
    notes:
      'Delivery note shipped by a carrier to a different destination address.',
    expected: {
      number: 'DDT/2026/1290',
      date: '2026-12-01',
      sender: generic(parties.bianchi),
      recipient: generic(parties.hotel),
      deliveryAddress: it('Via per Cernobbio 30', '22100', 'Como', 'CO'),
      transportReason: 'Vendita',
      transportBy: 'carrier',
      carrier: 'Trasporti Veloci Srl',
      transportStart: '2026-12-02',
      packages: 9,
      grossWeightKg: 380,
      goodsAppearance: 'Pallet',
      items: [
        {
          code: 'SD-ALBA',
          description: 'Sedia Alba rovere naturale',
          quantity: 40,
          unit: 'pz',
        },
        {
          code: 'TV-160',
          description: 'Tavolo Vela 160x90',
          quantity: 10,
          unit: 'pz',
        },
      ],
      orderReference: null,
    },
  };
}

function receiptPhoto(): EvalCase {
  return {
    id: 'receipt-photo',
    schema: 'receipt',
    lang: 'it',
    format: 'jpg',
    render: 'receipt-photo',
    notes: 'Phone photo of a till receipt: rotated, blurred, uneven light.',
    expected: {
      merchant: {
        name: 'Bar Pasticceria Aurora',
        vatId: 'IT06984320173',
        address: 'Via Roma 7, 10121 Torino',
      },
      date: '2026-12-05',
      time: '08:42',
      receiptNumber: '0047-0213',
      currency: 'EUR',
      items: [
        { description: 'Cappuccino', quantity: 2, amount: 3.4 },
        { description: 'Brioche crema', quantity: 2, amount: 3 },
        { description: 'Spremuta arancia', quantity: null, amount: 3.5 },
      ],
      total: 9.9,
      vatTotal: 0.9,
      paymentMethod: 'card',
    },
  };
}

function receiptText(): EvalCase {
  return {
    id: 'receipt-text',
    schema: 'receipt',
    lang: 'it',
    format: 'txt',
    render: 'receipt-text',
    notes: 'Plain-text receipt (as received by email), with a discount line.',
    expected: {
      merchant: {
        name: 'Farmacia San Marco',
        vatId: 'IT09422611088',
        address: 'Piazza San Marco 4, 42121 Reggio Emilia',
      },
      date: '2026-11-28',
      time: '17:05',
      receiptNumber: '2811-0091',
      currency: 'EUR',
      items: [
        { description: 'Crema mani 75 ml', quantity: null, amount: 8.9 },
        { description: 'Integratore vitamina D', quantity: 2, amount: 25.8 },
        { description: 'Sconto fedeltà', quantity: null, amount: -3 },
      ],
      total: 31.7,
      vatTotal: null,
      paymentMethod: 'cash',
    },
  };
}

function quoteIt(): EvalCase {
  const lines = [
    line('Sito web vetrina (5 pagine)', 1, null, 2800, 22),
    line('Integrazione prenotazioni online', 1, null, 1200, 22),
    line('Hosting e manutenzione (12 mesi)', 12, 'mesi', 45, 22),
  ];
  return {
    id: 'quote-it',
    schema: 'quote',
    lang: 'it',
    format: 'pdf',
    render: 'quote-pdf',
    notes: 'Quote with validity date and conditions.',
    expected: {
      number: 'PRV-2026-077',
      date: '2026-11-02',
      validUntil: '2026-12-02',
      currency: 'EUR',
      seller: generic(parties.agency),
      buyer: generic(parties.hotel),
      subject: 'Nuovo sito web Hotel Belvedere',
      lines,
      ...totalsFor(lines),
      conditions:
        "Acconto 40% all'accettazione, saldo alla consegna. Consegna entro 6 settimane.",
    },
  };
}

export const cases: EvalCase[] = [
  invoiceItBasic(),
  invoiceItProfessional(),
  invoiceItSplitPayment(),
  invoiceItForfettario(),
  invoiceItScan(),
  invoiceDe(),
  invoiceEn(),
  creditNoteFr(),
  ddtOwnTransport(),
  ddtCarrier(),
  receiptPhoto(),
  receiptText(),
  quoteIt(),
];

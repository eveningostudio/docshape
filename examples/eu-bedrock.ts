/**
 * Claude through Amazon Bedrock in an EU region, for data residency.
 *
 *   npm install @anthropic-ai/bedrock-sdk
 *   AWS_PROFILE=... node examples/eu-bedrock.ts eval/documents/ddt-carrier.pdf
 *
 * Check that the model is enabled in your account and region first.
 */
import { AnthropicBedrockMantle } from '@anthropic-ai/bedrock-sdk';
import { deliveryNoteSchema, extract } from '@eveningostudio/docshape';
import { anthropic } from '@eveningostudio/docshape/anthropic';

const provider = anthropic({
  client: new AnthropicBedrockMantle({ awsRegion: 'eu-central-1' }),
  model: 'anthropic.claude-opus-5-5',
  fallbacks: false, // server-side refusal fallback is a Claude API feature
});

const { data } = await extract(
  process.argv[2] ?? 'eval/documents/ddt-carrier.pdf',
  deliveryNoteSchema,
  { provider },
);
console.log(
  `DDT ${data.number}: ${data.items.length} items, carrier ${data.carrier ?? '-'}`,
);

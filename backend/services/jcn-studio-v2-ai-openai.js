'use strict';

const axios = require('axios');
const { ImageGenerationError } = require('./jcn-studio-v2-ai-design');

function buildPrompt({ prompt, style, placement, garment, palette }) {
  return [
    'Create a single isolated print graphic with a transparent background and clean edges.',
    'Interpret Filipino, Taglish or English. Keep the requested subject, colors and style.',
    'Preserve exact quoted lettering. Add no other words or watermarks.',
    'Show only the artwork. Exclude product photos, shirt mockups, hangers and people modeling clothes.',
    'Center the complete composition with a small clear margin on every edge.',
    `Print context: ${placement} of a ${garment.color} ${garment.category}. Style: ${style}.`,
    `Suggested ink colors if unspecified: ${palette.join(', ')}.`,
    'Customer brief: ' + JSON.stringify(prompt)
  ].join('\n');
}

function providerFailure(error) {
  const status = error.response?.status;
  const code = error.response?.data?.error?.code;
  if (['insufficient_quota', 'billing_hard_limit_reached', 'billing_not_active'].includes(code) || status === 402) {
    return 'billing';
  }
  if (status === 401 || status === 403) return 'provider_auth';
  if (status === 429) return 'rate_limit';
  if (status === 408 || status === 504 || ['ETIMEDOUT', 'ECONNABORTED'].includes(error.code)) return 'timeout';
  if (status === 400 || status === 422) return 'prompt_rejected';
  return 'generation_failed';
}

function createImageProvider(env, transport = axios) {
  const key = env.JCN_STUDIO_AI_OPENAI_API_KEY?.trim() || env.OPENAI_API_KEY?.trim();
  if (key?.includes('${')) return null;
  const model = env.JCN_STUDIO_AI_MODEL ?? 'gpt-image-2.6-flare';
  const quality = env.JCN_STUDIO_AI_QUALITY ?? 'low';
  const size = env.JCN_STUDIO_AI_SIZE ?? '1024x1024';
  if (!key || !['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst'].includes(model) ||
      !['low', 'medium', 'high'].includes(quality) ||
      !['1024x1024', '1536x1024', '1024x1536'].includes(size)) return null;

  return {
    // Only this price profile is covered by the v2 reservation.
    priced: model === 'gpt-image-2.6-flare' && quality === 'low' && size === '1024x1024',
    async generate(request, { signal }) {
      let response;
      try {
        // One POST. Never follow redirects or retry a potentially billable request.
        response = await transport.post('https://api.openai.com/v1/images/generations', {
          model, quality, size, n: 1, output_format: 'png', background: 'transparent',
          prompt: buildPrompt(request)
        }, {
          headers: { Authorization: 'Bearer ' + key },
          signal, timeout: 90_000, maxRedirects: 0, maxContentLength: 4_100_000
        });
      } catch (error) {
        throw new ImageGenerationError(providerFailure(error));
      }
      const images = response.data?.data;
      const encoded = images?.[0]?.b64_json;
      if (!Array.isArray(images) || images.length !== 1 || typeof encoded !== 'string' ||
          !encoded || encoded.length > 4_000_000) throw new ImageGenerationError('invalid_image');
      const original = Buffer.from(encoded, 'base64');
      if (original.toString('base64') !== encoded) throw new ImageGenerationError('invalid_image');
      const result = [original];
      const usage = response.data.usage;
      // Micro-USD for a text-only brief and one PNG. Missing usage keeps the full hold.
      if (Number.isSafeInteger(usage?.input_tokens) && usage.input_tokens > 0 &&
          Number.isSafeInteger(usage.output_tokens) && usage.output_tokens > 0) {
        result.estimatedMicros = usage.input_tokens * 5 + usage.output_tokens * 30;
      }
      return result;
    }
  };
}

module.exports = { createImageProvider };

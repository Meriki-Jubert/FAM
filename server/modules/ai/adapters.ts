import { GoogleGenAI } from '@google/genai';
import { getPresetEndpointUrl, type AiProviderType } from './presets.js';

export interface AiContentMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface AiMediaPart {
  type: 'image' | 'pdf';
  mimeType: string;
  base64Data: string;
}

export interface AiGenerateRequest {
  systemInstruction: string;
  messages: AiContentMessage[];
  media?: AiMediaPart[];
  jsonSchema?: Record<string, unknown>;
  expectJson?: boolean;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface AiGenerateResponse {
  text: string;
}

export interface ResolvedAiProvider {
  id: string;
  name: string;
  providerType: AiProviderType;
  model: string;
  apiKey: string;
  supportsVision: boolean;
  priority: number;
  source: 'db' | 'env';
}

export interface AiProviderAdapter {
  readonly providerType: AiProviderType;
  generate(provider: ResolvedAiProvider, req: AiGenerateRequest): Promise<AiGenerateResponse>;
}

const DEFAULT_TIMEOUT_MS = 35_000;

function withTimeoutSignal(timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

function sanitizeErrorMessage(raw: string): string {
  // Never echo keys or bearer tokens into logs or client errors.
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(/sk-[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(/hf_[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(/gsk_[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .slice(0, 260);
}

export function createGeminiAdapter(): AiProviderAdapter {
  return {
    providerType: 'gemini',
    async generate(provider, req) {
      const ai = new GoogleGenAI({
        apiKey: provider.apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const hasHistory = req.messages.length > 1;
      const hasMedia = Array.isArray(req.media) && req.media.length > 0;

      let input: unknown;
      if (!hasHistory && !hasMedia) {
        input = req.messages[0]?.text ?? '';
      } else if (!hasHistory && hasMedia) {
        const blocks: Array<Record<string, unknown>> = [];
        for (const item of req.media ?? []) {
          blocks.push({
            type: item.type === 'pdf' ? 'document' : 'image',
            mime_type: item.mimeType,
            data: item.base64Data,
          });
        }
        blocks.push({ type: 'text', text: req.messages[0]?.text ?? '' });
        input = blocks;
      } else {
        input = req.messages.map((msg, idx) => {
          const isLastUser = idx === req.messages.length - 1 && msg.role === 'user';
          const content: Array<Record<string, unknown>> = [];
          if (isLastUser && hasMedia) {
            for (const item of req.media ?? []) {
              content.push({
                type: item.type === 'pdf' ? 'document' : 'image',
                mime_type: item.mimeType,
                data: item.base64Data,
              });
            }
          }
          content.push({ type: 'text', text: msg.text });
          if (msg.role === 'assistant') {
            return { type: 'model_output', content };
          }
          return { type: 'user_input', content };
        });
      }

      const payload: Record<string, unknown> = {
        model: provider.model,
        system_instruction: req.systemInstruction,
        input,
        store: false,
      };

      // Gemini 3+ defaults to deep ("high") thinking, far too slow for chat and slip reading
      if (/^gemini-(3|4|helium)/.test(provider.model)) {
        payload.generation_config = { thinking_level: 'low' };
      }

      if (req.expectJson) {
        payload.response_format = req.jsonSchema
          ? {
              type: 'text',
              mime_type: 'application/json',
              schema: req.jsonSchema,
            }
          : {
              type: 'text',
              mime_type: 'application/json',
            };
      }

      try {
        // Own timer as well, so a stalled call can never hang the chat
        const limitMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        let timer: NodeJS.Timeout | undefined;
        const interaction = await Promise.race([
          ai.interactions.create(
            payload as Parameters<typeof ai.interactions.create>[0],
            { timeout: limitMs, maxRetries: 0 },
          ),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${provider.name} request timed out.`)), limitMs);
          }),
        ]).finally(() => clearTimeout(timer));
        const text = (interaction as { output_text?: string }).output_text?.trim() ?? '';
        if (!text) {
          throw new Error('Gemini returned an empty response.');
        }
        return { text };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(sanitizeErrorMessage(message));
      }
    },
  };
}

export function createOpenAiCompatibleAdapter(
  providerType: Exclude<AiProviderType, 'gemini'>,
  fetchImpl: typeof fetch = fetch,
): AiProviderAdapter {
  const endpointUrl = getPresetEndpointUrl(providerType);
  if (!endpointUrl) {
    throw new Error(`No preset endpoint URL configured for provider type: ${providerType}`);
  }

  return {
    providerType,
    async generate(provider, req) {
      if (req.media?.some((m) => m.type === 'pdf')) {
        throw new Error(`${provider.name} does not support raw PDF uploads directly.`);
      }

      const openAiMessages: Array<Record<string, unknown>> = [
        { role: 'system', content: req.systemInstruction },
      ];

      req.messages.forEach((msg, idx) => {
        const isLastUser = idx === req.messages.length - 1 && msg.role === 'user';
        const images = isLastUser ? (req.media ?? []).filter((m) => m.type === 'image') : [];
        if (images.length > 0) {
          const content: Array<Record<string, unknown>> = [{ type: 'text', text: msg.text }];
          for (const img of images) {
            content.push({
              type: 'image_url',
              image_url: { url: `data:${img.mimeType};base64,${img.base64Data}` },
            });
          }
          openAiMessages.push({ role: msg.role, content });
        } else {
          openAiMessages.push({ role: msg.role, content: msg.text });
        }
      });

      const body: Record<string, unknown> = {
        model: provider.model,
        messages: openAiMessages,
      };
      if (req.maxTokens && req.maxTokens > 0) {
        body.max_tokens = req.maxTokens;
      }
      if (req.expectJson) {
        body.response_format = { type: 'json_object' };
      }

      const { signal, cleanup } = withTimeoutSignal(req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      try {
        const response = await fetchImpl(endpointUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${provider.apiKey}`,
          },
          body: JSON.stringify(body),
          signal,
        });

        const rawText = await response.text();
        if (!response.ok) {
          let detail = `HTTP ${response.status}`;
          try {
            const parsedErr = JSON.parse(rawText) as { error?: { message?: string } | string };
            if (typeof parsedErr.error === 'string') detail = `${detail}: ${parsedErr.error}`;
            else if (parsedErr.error?.message) detail = `${detail}: ${parsedErr.error.message}`;
          } catch {
            // Keep HTTP status only
          }
          throw new Error(sanitizeErrorMessage(detail));
        }

        const data = JSON.parse(rawText) as {
          choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
        };
        const content = data.choices?.[0]?.message?.content;
        const text =
          typeof content === 'string'
            ? content.trim()
            : Array.isArray(content)
              ? content
                  .filter((p) => p.type === 'text' && typeof p.text === 'string')
                  .map((p) => p.text!)
                  .join('')
                  .trim()
              : '';

        if (!text) {
          throw new Error(`${provider.name} returned an empty response.`);
        }
        return { text };
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          throw new Error(`${provider.name} request timed out.`);
        }
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(sanitizeErrorMessage(message));
      } finally {
        cleanup();
      }
    },
  };
}

export function getDefaultAdapters(fetchImpl: typeof fetch = fetch): Record<AiProviderType, AiProviderAdapter> {
  return {
    gemini: createGeminiAdapter(),
    huggingface: createOpenAiCompatibleAdapter('huggingface', fetchImpl),
    groq: createOpenAiCompatibleAdapter('groq', fetchImpl),
    openrouter: createOpenAiCompatibleAdapter('openrouter', fetchImpl),
  };
}

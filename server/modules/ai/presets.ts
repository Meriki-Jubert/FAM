export type AiProviderType = 'gemini' | 'huggingface' | 'groq' | 'openrouter';

export interface AiProviderPreset {
  type: AiProviderType;
  label: string;
  endpointUrl: string | null; // null for Gemini SDK adapter
  defaultModel: string;
  defaultVision: boolean;
  notes: string;
}

// Strict allowlist of built-in provider presets. Custom URLs are never accepted.
export const AI_PROVIDER_PRESETS: Record<AiProviderType, AiProviderPreset> = {
  gemini: {
    type: 'gemini',
    label: 'Google Gemini',
    endpointUrl: null,
    defaultModel: 'gemini-helium',
    defaultVision: true,
    notes: 'Uses the official Gemini Interactions API. Supports text, vision, and PDFs.',
  },
  huggingface: {
    type: 'huggingface',
    label: 'Hugging Face Router',
    endpointUrl: 'https://router.huggingface.co/v1/chat/completions',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    defaultVision: false,
    notes: 'OpenAI-compatible Hugging Face Inference Router preset.',
  },
  groq: {
    type: 'groq',
    label: 'Groq',
    endpointUrl: 'https://api.groq.com/openai/v1/chat/completions',
    defaultModel: 'llama-3.3-70b-versatile',
    defaultVision: false,
    notes: 'OpenAI-compatible Groq preset for fast text responses.',
  },
  openrouter: {
    type: 'openrouter',
    label: 'OpenRouter',
    endpointUrl: 'https://openrouter.ai/api/v1/chat/completions',
    defaultModel: 'google/gemini-2.5-flash',
    defaultVision: true,
    notes: 'OpenAI-compatible OpenRouter preset supporting many models.',
  },
};

export const ALLOWED_PROVIDER_TYPES: AiProviderType[] = [
  'gemini',
  'huggingface',
  'groq',
  'openrouter',
];

export function isValidProviderType(value: string): value is AiProviderType {
  return value === 'gemini' || value === 'huggingface' || value === 'groq' || value === 'openrouter';
}

export function getPresetEndpointUrl(type: AiProviderType): string | null {
  return AI_PROVIDER_PRESETS[type].endpointUrl;
}

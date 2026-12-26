import type pg from 'pg';
import { formatDoualaDateKey } from '../focus/doualaTime.js';
import {
  getDefaultAdapters,
  type AiGenerateRequest,
  type AiProviderAdapter,
  type ResolvedAiProvider,
} from './adapters.js';
import { decryptApiKey, encryptApiKey, isEncryptionConfigured, maskApiKeyLast4 } from './crypto.js';
import { AI_PROVIDER_PRESETS, isValidProviderType, type AiProviderType } from './presets.js';

export interface AiSettingsDTO {
  dailyMessageLimit: number;
  envGeminiConfigured: boolean;
  envGeminiEnabled: boolean;
  envGeminiModel: string;
  envGeminiPriority: number;
  encryptionConfigured: boolean;
}

export interface AiProviderAdminDTO {
  id: string;
  name: string;
  providerType: AiProviderType;
  model: string;
  keyLast4: string;
  isEnabled: boolean;
  supportsVision: boolean;
  priority: number;
  lastTestStatus: 'ok' | 'error' | null;
  lastTestMessage: string | null;
  lastTestedAt: string | null;
  source: 'db' | 'env';
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AiFallbackAttempt {
  providerName: string;
  providerType: AiProviderType;
  model: string;
  ok: boolean;
  error?: string;
}

export interface AiFallbackResult {
  text: string;
  providerId: string;
  providerName: string;
  providerType: AiProviderType;
  model: string;
  usedFallback: boolean;
  attempts: AiFallbackAttempt[];
}

export interface AiEnvConfig {
  geminiApiKey?: string | null;
  aiSecretKey?: string | null;
}

export interface AiUsageStatus {
  dateKey: string;
  usedMessages: number;
  dailyLimit: number;
  remainingMessages: number;
  pdfReadsToday: number;
}

interface ProviderRow {
  id: string;
  name: string;
  provider_type: string;
  model: string;
  encrypted_api_key: string;
  key_last4: string;
  is_enabled: boolean;
  supports_vision: boolean;
  priority: number;
  last_test_status: 'ok' | 'error' | null;
  last_test_message: string | null;
  last_tested_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface SettingsRow {
  daily_message_limit: number;
  env_gemini_enabled: boolean;
  env_gemini_model: string;
  env_gemini_priority: number;
}

export async function getAiSettings(pool: pg.Pool, env: AiEnvConfig): Promise<AiSettingsDTO> {
  const res = await pool.query<SettingsRow>(
    `SELECT daily_message_limit, env_gemini_enabled, env_gemini_model, env_gemini_priority
     FROM ai_settings WHERE id = 1`,
  );
  const row = res.rows[0];
  return {
    dailyMessageLimit: row ? Number(row.daily_message_limit) : 30,
    envGeminiConfigured: Boolean(env.geminiApiKey && env.geminiApiKey.trim().length > 0),
    envGeminiEnabled: row ? Boolean(row.env_gemini_enabled) : true,
    envGeminiModel: row?.env_gemini_model || AI_PROVIDER_PRESETS.gemini.defaultModel,
    envGeminiPriority: row ? Number(row.env_gemini_priority) : 900,
    encryptionConfigured: isEncryptionConfigured(env.aiSecretKey),
  };
}

export async function updateAiSettings(
  pool: pg.Pool,
  userId: string,
  patch: {
    dailyMessageLimit?: number;
    envGeminiEnabled?: boolean;
    envGeminiModel?: string;
    envGeminiPriority?: number;
  },
  env: AiEnvConfig,
): Promise<AiSettingsDTO> {
  await pool.query(
    `INSERT INTO ai_settings (id, daily_message_limit, env_gemini_enabled, env_gemini_model, env_gemini_priority, updated_by, updated_at)
     VALUES (1, COALESCE($1, 30), COALESCE($2, TRUE), COALESCE($3, 'gemini-helium'), COALESCE($4, 900), $5, NOW())
     ON CONFLICT (id) DO UPDATE SET
       daily_message_limit = COALESCE($1, ai_settings.daily_message_limit),
       env_gemini_enabled = COALESCE($2, ai_settings.env_gemini_enabled),
       env_gemini_model = COALESCE($3, ai_settings.env_gemini_model),
       env_gemini_priority = COALESCE($4, ai_settings.env_gemini_priority),
       updated_by = $5,
       updated_at = NOW()`,
    [
      patch.dailyMessageLimit ?? null,
      patch.envGeminiEnabled ?? null,
      patch.envGeminiModel?.trim() || null,
      patch.envGeminiPriority ?? null,
      userId,
    ],
  );
  return getAiSettings(pool, env);
}

function mapProviderRowToAdminDto(row: ProviderRow): AiProviderAdminDTO {
  return {
    id: row.id,
    name: row.name,
    providerType: isValidProviderType(row.provider_type) ? row.provider_type : 'gemini',
    model: row.model,
    keyLast4: row.key_last4,
    isEnabled: row.is_enabled,
    supportsVision: row.supports_vision,
    priority: row.priority,
    lastTestStatus: row.last_test_status,
    lastTestMessage: row.last_test_message,
    lastTestedAt: row.last_tested_at ? row.last_tested_at.toISOString() : null,
    source: 'db',
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listAiProvidersForAdmin(
  pool: pg.Pool,
  env: AiEnvConfig,
): Promise<{ providers: AiProviderAdminDTO[]; settings: AiSettingsDTO }> {
  const [settings, rowsRes] = await Promise.all([
    getAiSettings(pool, env),
    pool.query<ProviderRow>(
      `SELECT id, name, provider_type, model, encrypted_api_key, key_last4, is_enabled,
              supports_vision, priority, last_test_status, last_test_message, last_tested_at,
              created_at, updated_at
       FROM ai_providers
       ORDER BY priority ASC, created_at ASC`,
    ),
  ]);

  const providers = rowsRes.rows.map(mapProviderRowToAdminDto);
  if (settings.envGeminiConfigured) {
    providers.push({
      id: 'env-gemini',
      name: 'Gemini (.env default)',
      providerType: 'gemini',
      model: settings.envGeminiModel,
      keyLast4: '.env',
      isEnabled: settings.envGeminiEnabled,
      supportsVision: true,
      priority: settings.envGeminiPriority,
      lastTestStatus: null,
      lastTestMessage: null,
      lastTestedAt: null,
      source: 'env',
      createdAt: null,
      updatedAt: null,
    });
  }

  providers.sort((a, b) => a.priority - b.priority);
  return { providers, settings };
}

export async function createAiProvider(
  pool: pg.Pool,
  input: {
    name: string;
    providerType: AiProviderType;
    model: string;
    apiKey: string;
    isEnabled: boolean;
    supportsVision: boolean;
    priority: number;
    createdBy: string;
  },
  env: AiEnvConfig,
): Promise<AiProviderAdminDTO> {
  if (!isEncryptionConfigured(env.aiSecretKey)) {
    throw new Error('AI_SECRET_KEY is not set in the server environment. Configure AI_SECRET_KEY before saving provider keys.');
  }
  const encrypted = encryptApiKey(input.apiKey, env.aiSecretKey!);
  const last4 = maskApiKeyLast4(input.apiKey);

  const res = await pool.query<ProviderRow>(
    `INSERT INTO ai_providers (
       name, provider_type, model, encrypted_api_key, key_last4,
       is_enabled, supports_vision, priority, created_by
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [
      input.name.trim(),
      input.providerType,
      input.model.trim(),
      encrypted,
      last4,
      input.isEnabled,
      input.supportsVision,
      input.priority,
      input.createdBy,
    ],
  );
  return mapProviderRowToAdminDto(res.rows[0]);
}

export async function updateAiProvider(
  pool: pg.Pool,
  id: string,
  patch: {
    name?: string;
    model?: string;
    apiKey?: string;
    isEnabled?: boolean;
    supportsVision?: boolean;
    priority?: number;
  },
  env: AiEnvConfig,
): Promise<AiProviderAdminDTO | null> {
  let encrypted: string | null = null;
  let last4: string | null = null;
  if (patch.apiKey && patch.apiKey.trim()) {
    if (!isEncryptionConfigured(env.aiSecretKey)) {
      throw new Error('AI_SECRET_KEY is not set in the server environment.');
    }
    encrypted = encryptApiKey(patch.apiKey, env.aiSecretKey!);
    last4 = maskApiKeyLast4(patch.apiKey);
  }

  const res = await pool.query<ProviderRow>(
    `UPDATE ai_providers
     SET name = COALESCE($2, name),
         model = COALESCE($3, model),
         encrypted_api_key = COALESCE($4, encrypted_api_key),
         key_last4 = COALESCE($5, key_last4),
         is_enabled = COALESCE($6, is_enabled),
         supports_vision = COALESCE($7, supports_vision),
         priority = COALESCE($8, priority),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      patch.name?.trim() || null,
      patch.model?.trim() || null,
      encrypted,
      last4,
      patch.isEnabled ?? null,
      patch.supportsVision ?? null,
      patch.priority ?? null,
    ],
  );
  return res.rows[0] ? mapProviderRowToAdminDto(res.rows[0]) : null;
}

export async function deleteAiProvider(pool: pg.Pool, id: string): Promise<AiProviderAdminDTO | null> {
  const res = await pool.query<ProviderRow>(
    `DELETE FROM ai_providers WHERE id = $1 RETURNING *`,
    [id],
  );
  return res.rows[0] ? mapProviderRowToAdminDto(res.rows[0]) : null;
}

export async function recordProviderTestResult(
  pool: pg.Pool,
  id: string,
  status: 'ok' | 'error',
  message: string,
): Promise<void> {
  await pool.query(
    `UPDATE ai_providers
     SET last_test_status = $2,
         last_test_message = $3,
         last_tested_at = NOW(),
         updated_at = NOW()
     WHERE id = $1`,
    [id, status, message.slice(0, 260)],
  );
}

export async function getResolvedProviderById(
  pool: pg.Pool,
  id: string,
  env: AiEnvConfig,
): Promise<ResolvedAiProvider | null> {
  if (id === 'env-gemini') {
    if (!env.geminiApiKey?.trim()) return null;
    const settings = await getAiSettings(pool, env);
    return {
      id: 'env-gemini',
      name: 'Gemini (.env default)',
      providerType: 'gemini',
      model: settings.envGeminiModel,
      apiKey: env.geminiApiKey.trim(),
      supportsVision: true,
      priority: settings.envGeminiPriority,
      source: 'env',
    };
  }

  const res = await pool.query<ProviderRow>(
    `SELECT * FROM ai_providers WHERE id = $1`,
    [id],
  );
  const row = res.rows[0];
  if (!row || !isValidProviderType(row.provider_type)) return null;
  if (!isEncryptionConfigured(env.aiSecretKey)) {
    throw new Error('AI_SECRET_KEY is not configured; cannot decrypt stored API key.');
  }
  return {
    id: row.id,
    name: row.name,
    providerType: row.provider_type,
    model: row.model,
    apiKey: decryptApiKey(row.encrypted_api_key, env.aiSecretKey!),
    supportsVision: row.supports_vision,
    priority: row.priority,
    source: 'db',
  };
}

export async function getEffectiveEnabledProviders(
  pool: pg.Pool,
  env: AiEnvConfig,
): Promise<ResolvedAiProvider[]> {
  const settings = await getAiSettings(pool, env);
  const out: ResolvedAiProvider[] = [];

  if (isEncryptionConfigured(env.aiSecretKey)) {
    const res = await pool.query<ProviderRow>(
      `SELECT * FROM ai_providers WHERE is_enabled = TRUE ORDER BY priority ASC, created_at ASC`,
    );
    for (const row of res.rows) {
      if (!isValidProviderType(row.provider_type)) continue;
      try {
        const apiKey = decryptApiKey(row.encrypted_api_key, env.aiSecretKey!);
        out.push({
          id: row.id,
          name: row.name,
          providerType: row.provider_type,
          model: row.model,
          apiKey,
          supportsVision: row.supports_vision,
          priority: row.priority,
          source: 'db',
        });
      } catch (err) {
        console.error(
          `Skipping AI provider ${row.name}: unable to decrypt key (${err instanceof Error ? err.message : String(err)})`,
        );
      }
    }
  }

  if (env.geminiApiKey?.trim() && settings.envGeminiEnabled) {
    out.push({
      id: 'env-gemini',
      name: 'Gemini (.env default)',
      providerType: 'gemini',
      model: settings.envGeminiModel,
      apiKey: env.geminiApiKey.trim(),
      supportsVision: true,
      priority: settings.envGeminiPriority,
      source: 'env',
    });
  }

  out.sort((a, b) => a.priority - b.priority);
  return out;
}

/**
 * Pure priority-order fallback executor.
 * Tries each enabled provider in order; on rate limit, timeout, network, or provider error,
 * automatically moves to the next candidate and records which provider answered.
 */
export async function runWithProviderFallback(
  providers: ResolvedAiProvider[],
  req: AiGenerateRequest,
  options: {
    requireVision?: boolean;
    requirePdf?: boolean;
    adapters?: Record<AiProviderType, AiProviderAdapter>;
  } = {},
): Promise<AiFallbackResult> {
  const adapters = options.adapters ?? getDefaultAdapters();
  const candidates = providers
    .slice()
    .sort((a, b) => a.priority - b.priority)
    .filter((p) => {
      if (options.requireVision && !p.supportsVision) return false;
      if (options.requirePdf && p.providerType !== 'gemini') return false;
      return true;
    });

  if (candidates.length === 0) {
    if (options.requireVision) {
      throw new Error('No vision-capable AI provider is enabled right now.');
    }
    if (options.requirePdf) {
      throw new Error('No Gemini PDF-capable AI provider is enabled for scanned documents.');
    }
    throw new Error('No AI providers are enabled on this server.');
  }

  const attempts: AiFallbackAttempt[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const adapter = adapters[candidate.providerType];
    try {
      const response = await adapter.generate(candidate, req);
      attempts.push({
        providerName: candidate.name,
        providerType: candidate.providerType,
        model: candidate.model,
        ok: true,
      });
      return {
        text: response.text,
        providerId: candidate.id,
        providerName: candidate.name,
        providerType: candidate.providerType,
        model: candidate.model,
        usedFallback: i > 0,
        attempts,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      attempts.push({
        providerName: candidate.name,
        providerType: candidate.providerType,
        model: candidate.model,
        ok: false,
        error: message,
      });
    }
  }

  const summary = attempts.map((a) => `${a.providerName}: ${a.error ?? 'failed'}`).join(' | ');
  throw new Error(`All enabled AI providers failed. ${summary}`);
}

export interface AiJsonFallbackResult<T> extends AiFallbackResult {
  data: T;
  retriedSameProvider: boolean;
}

/**
 * Priority-order JSON executor with single same-provider retry on invalid/malformed output.
 * - Transport/rate-limit/timeout errors move immediately to the next enabled provider.
 * - Invalid JSON or schema validation errors retry the SAME provider once with the exact error,
 *   then move to the next enabled provider if it still fails.
 * - Error messages always name the provider(s) and model(s) that failed.
 */
export async function runJsonWithRetryAndFallback<T>(
  providers: ResolvedAiProvider[],
  req: AiGenerateRequest,
  validate: (rawText: string) => T,
  options: {
    requireVision?: boolean;
    requirePdf?: boolean;
    adapters?: Record<AiProviderType, AiProviderAdapter>;
  } = {},
): Promise<AiJsonFallbackResult<T>> {
  const adapters = options.adapters ?? getDefaultAdapters();
  const candidates = providers
    .slice()
    .sort((a, b) => a.priority - b.priority)
    .filter((p) => {
      if (options.requireVision && !p.supportsVision) return false;
      if (options.requirePdf && p.providerType !== 'gemini') return false;
      return true;
    });

  if (candidates.length === 0) {
    if (options.requireVision) {
      throw new Error('No vision-capable AI provider is enabled right now.');
    }
    if (options.requirePdf) {
      throw new Error('No Gemini PDF-capable AI provider is enabled for scanned documents.');
    }
    throw new Error('No AI providers are enabled on this server.');
  }

  const attempts: AiFallbackAttempt[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const candidate = candidates[i];
    const adapter = adapters[candidate.providerType];
    let currentReq: AiGenerateRequest = { ...req, expectJson: true };

    for (let retryAttempt = 0; retryAttempt < 2; retryAttempt += 1) {
      let responseText: string;
      try {
        const response = await adapter.generate(candidate, currentReq);
        responseText = response.text;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        attempts.push({
          providerName: candidate.name,
          providerType: candidate.providerType,
          model: candidate.model,
          ok: false,
          error: message,
        });
        break;
      }

      try {
        const data = validate(responseText);
        attempts.push({
          providerName: candidate.name,
          providerType: candidate.providerType,
          model: candidate.model,
          ok: true,
        });
        return {
          data,
          text: responseText,
          providerId: candidate.id,
          providerName: candidate.name,
          providerType: candidate.providerType,
          model: candidate.model,
          usedFallback: i > 0,
          retriedSameProvider: retryAttempt > 0,
          attempts,
        };
      } catch (err) {
        const validationMessage = err instanceof Error ? err.message : String(err);
        if (retryAttempt === 0) {
          currentReq = {
            ...req,
            expectJson: true,
            messages: [
              ...req.messages,
              { role: 'assistant', text: responseText.slice(0, 3000) },
              {
                role: 'user',
                text: `Your previous reply did not match the required JSON format. Error: ${validationMessage}. Reply again with ONLY the corrected raw JSON matching the exact example shape. Do not include markdown fences or extra commentary.`,
              },
            ],
          };
          continue;
        }
        attempts.push({
          providerName: candidate.name,
          providerType: candidate.providerType,
          model: candidate.model,
          ok: false,
          error: `Invalid JSON after retry: ${validationMessage}`,
        });
      }
    }
  }

  const summary = attempts
    .filter((a) => !a.ok)
    .map((a) => `${a.providerName} (${a.model}): ${a.error ?? 'failed'}`)
    .join(' | ');
  throw new Error(
    candidates.length === 1
      ? `AI provider failed — ${summary}`
      : `All enabled AI providers failed. ${summary}`,
  );
}

export async function getUserAiUsage(
  pool: pg.Pool,
  userId: string,
  env: AiEnvConfig,
  nowMs: number = Date.now(),
): Promise<AiUsageStatus> {
  const dateKey = formatDoualaDateKey(nowMs);
  const [settings, usageRes] = await Promise.all([
    getAiSettings(pool, env),
    pool.query<{ message_count: number; pdf_read_count: number }>(
      `SELECT message_count, pdf_read_count FROM ai_usage_daily WHERE user_id = $1 AND date_key = $2`,
      [userId, dateKey],
    ),
  ]);
  const usedMessages = usageRes.rows[0]?.message_count ?? 0;
  const pdfReadsToday = usageRes.rows[0]?.pdf_read_count ?? 0;
  return {
    dateKey,
    usedMessages,
    dailyLimit: settings.dailyMessageLimit,
    remainingMessages: Math.max(0, settings.dailyMessageLimit - usedMessages),
    pdfReadsToday,
  };
}

export async function consumeDailyMessageSlot(
  pool: pg.Pool,
  userId: string,
  env: AiEnvConfig,
  nowMs: number = Date.now(),
): Promise<{ allowed: boolean; usage: AiUsageStatus }> {
  const settings = await getAiSettings(pool, env);
  const dateKey = formatDoualaDateKey(nowMs);
  const limit = settings.dailyMessageLimit;

  const res = await pool.query<{ message_count: number; pdf_read_count: number }>(
    `INSERT INTO ai_usage_daily (user_id, date_key, message_count, pdf_read_count, updated_at)
     VALUES ($1, $2, 1, 0, NOW())
     ON CONFLICT (user_id, date_key) DO UPDATE
       SET message_count = ai_usage_daily.message_count + 1,
           updated_at = NOW()
     WHERE ai_usage_daily.message_count < $3
     RETURNING message_count, pdf_read_count`,
    [userId, dateKey, limit],
  );

  if (res.rows.length === 0) {
    const usage = await getUserAiUsage(pool, userId, env, nowMs);
    return { allowed: false, usage };
  }

  return {
    allowed: true,
    usage: {
      dateKey,
      usedMessages: res.rows[0].message_count,
      dailyLimit: limit,
      remainingMessages: Math.max(0, limit - res.rows[0].message_count),
      pdfReadsToday: res.rows[0].pdf_read_count,
    },
  };
}

export async function incrementDailyPdfReadCount(
  pool: pg.Pool,
  userId: string,
  env: AiEnvConfig,
  nowMs: number = Date.now(),
): Promise<{ allowed: boolean; remaining: number }> {
  const settings = await getAiSettings(pool, env);
  const dateKey = formatDoualaDateKey(nowMs);
  const limit = settings.dailyMessageLimit;

  const res = await pool.query<{ pdf_read_count: number }>(
    `INSERT INTO ai_usage_daily (user_id, date_key, message_count, pdf_read_count, updated_at)
     VALUES ($1, $2, 0, 1, NOW())
     ON CONFLICT (user_id, date_key) DO UPDATE
       SET pdf_read_count = ai_usage_daily.pdf_read_count + 1,
           updated_at = NOW()
     WHERE ai_usage_daily.pdf_read_count < $3
     RETURNING pdf_read_count`,
    [userId, dateKey, limit],
  );

  if (res.rows.length === 0) {
    return { allowed: false, remaining: 0 };
  }
  return { allowed: true, remaining: Math.max(0, limit - res.rows[0].pdf_read_count) };
}

export async function hasUserAcknowledgedAiNotice(pool: pg.Pool, userId: string): Promise<boolean> {
  const res = await pool.query<{ notice_acknowledged_at: Date | null }>(
    `SELECT notice_acknowledged_at FROM ai_user_preferences WHERE user_id = $1`,
    [userId],
  );
  return Boolean(res.rows[0]?.notice_acknowledged_at);
}

export async function acknowledgeAiNotice(pool: pg.Pool, userId: string): Promise<string> {
  const res = await pool.query<{ notice_acknowledged_at: Date }>(
    `INSERT INTO ai_user_preferences (user_id, notice_acknowledged_at, updated_at)
     VALUES ($1, NOW(), NOW())
     ON CONFLICT (user_id) DO UPDATE
       SET notice_acknowledged_at = COALESCE(ai_user_preferences.notice_acknowledged_at, NOW()),
           updated_at = NOW()
     RETURNING notice_acknowledged_at`,
    [userId],
  );
  return res.rows[0].notice_acknowledged_at.toISOString();
}

export async function getAiAvailabilitySummary(
  pool: pg.Pool,
  env: AiEnvConfig,
): Promise<{
  available: boolean;
  hasVision: boolean;
  hasPdfCapable: boolean;
  providerCount: number;
  providers: Array<{ name: string; providerType: AiProviderType; model: string; supportsVision: boolean }>;
}> {
  const providers = await getEffectiveEnabledProviders(pool, env);
  return {
    available: providers.length > 0,
    hasVision: providers.some((p) => p.supportsVision),
    hasPdfCapable: providers.some((p) => p.providerType === 'gemini'),
    providerCount: providers.length,
    providers: providers.map((p) => ({
      name: p.name,
      providerType: p.providerType,
      model: p.model,
      supportsVision: p.supportsVision,
    })),
  };
}

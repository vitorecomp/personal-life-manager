/**
 * `POST /api/game/generate` (intelligence service): one Nano Banana (Gemini image) generation.
 * The key stays on the server; the server wraps the text in its own prompt templates (one
 * creature, full body, side view facing left, plain white background).
 */
import { ApiError, apiPost } from '../../../../shared/api/http';
import type { PoseKey } from './frames';

export type GenerateRequest =
  | { step: 'reference'; prompt: string; reference_png_base64?: string }
  | { step: 'pose'; pose: PoseKey; base_png_base64: string; prompt?: string };

export interface GenerateResponse {
  png_base64: string;
  mime: string;
  model?: string;
  step: string;
  pose?: PoseKey | null;
  /** Generations left today on the server (`null` when the server did not say). */
  remaining_today?: number | null;
}

export const GENERATE_PATH = '/api/game/generate';

export const NOT_CONFIGURED_MESSAGE = 'Nano Banana is not configured: set NANOBANANA_API in .env';

export async function generateImage(request: GenerateRequest): Promise<GenerateResponse> {
  const res = await apiPost<GenerateResponse>(GENERATE_PATH, request);
  if (!res || typeof res.png_base64 !== 'string' || res.png_base64.length === 0) {
    throw new ApiError('The generator answered without an image.', 502, res);
  }
  return res;
}

export interface GenerateFailure {
  message: string;
  /** 503 not configured / 429 daily limit: further calls fail the same way, so stop asking. */
  fatal: boolean;
  status: number | null;
}

function bodyMessage(body: unknown): string | null {
  if (body && typeof body === 'object' && typeof (body as { message?: unknown }).message === 'string') {
    const m = (body as { message: string }).message.trim();
    return m || null;
  }
  return null;
}

/** What to tell the user about a failed generation. */
export function describeGenerateError(err: unknown): GenerateFailure {
  if (err instanceof ApiError) {
    const msg = bodyMessage(err.body);
    if (err.status === 503) {
      const code = err.body && typeof err.body === 'object' ? (err.body as { error?: unknown }).error : null;
      return {
        message: code === 'not_configured' || !msg ? NOT_CONFIGURED_MESSAGE : msg,
        fatal: true,
        status: 503,
      };
    }
    if (err.status === 429) {
      return {
        message: `Daily generation limit reached${msg ? `: ${msg}` : ''}. Try again tomorrow.`,
        fatal: true,
        status: 429,
      };
    }
    if (err.status === 502) {
      return { message: `The image model failed: ${msg ?? err.message ?? 'upstream error'}`, fatal: false, status: 502 };
    }
    return { message: msg ?? err.message ?? `HTTP ${err.status}`, fatal: false, status: err.status };
  }
  if (err instanceof Error && err.message) return { message: err.message, fatal: false, status: null };
  return { message: 'Generation failed', fatal: false, status: null };
}

import { getRawInitData } from '@/shared/lib/telegram';
import { edgeFunctionErrorCode } from '@/features/decks/aiDeckError';
import { supabase } from '@/shared/lib/supabase';

export interface SmartDeckBuildCard {
  id: string;
  name: string;
  name_en: string | null;
  photo_url: string | null;
  category: string;
}

export interface SmartDeckBuildResult {
  title?: string;
  message?: string;
  cards: SmartDeckBuildCard[];
}

const POLL_INTERVAL_MS = 4_000;
const MAX_WAIT_MS = 12 * 60_000;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function invokeBuilder(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.functions.invoke('smart-deck-builder', { body });
  if (error) {
    const code = await edgeFunctionErrorCode(error);
    throw new Error(code || 'request_failed');
  }
  if (!data || typeof data !== 'object') throw new Error('request_failed');
  if (typeof data.error === 'string') throw new Error(data.error);
  return data as Record<string, unknown>;
}

/**
 * Submit a deck request to the local Ollama worker and wait for its result.
 * The Edge Function verifies Telegram ownership on every poll; only a
 * source-grounded, active-card allowlist can be returned to the browser.
 */
export async function buildSmartDeck(
  prompt: string,
  language: 'ru' | 'en',
  currentCardIds: string[] = [],
  targetCardCount = 20,
): Promise<SmartDeckBuildResult> {
  const initData = getRawInitData();
  if (!initData) throw new Error('telegram_auth_required');

  const submitted = await invokeBuilder({
    prompt,
    language,
    init_data: initData,
    current_card_ids: currentCardIds,
    target_card_count: targetCardCount,
  });

  if (Array.isArray(submitted.cards)) {
    return submitted as unknown as SmartDeckBuildResult;
  }

  const jobId = typeof submitted.job_id === 'string' ? submitted.job_id : '';
  if (!jobId || !['queued', 'running'].includes(String(submitted.status))) {
    throw new Error('invalid_local_ai_job');
  }

  const deadline = Date.now() + MAX_WAIT_MS;
  while (Date.now() < deadline) {
    await wait(POLL_INTERVAL_MS);
    const status = await invokeBuilder({ job_id: jobId, init_data: initData });
    if (status.status === 'completed' && Array.isArray(status.cards)) {
      return status as unknown as SmartDeckBuildResult;
    }
    if (status.status === 'failed') {
      throw new Error(typeof status.error === 'string' ? status.error : 'deck_build_failed');
    }
    if (status.status !== 'queued' && status.status !== 'running') {
      throw new Error('invalid_local_ai_job_status');
    }
  }

  throw new Error('local_ai_timeout');
}

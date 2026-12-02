import { describe, expect, it } from 'vitest';
import { aiDeckErrorMessage, edgeFunctionErrorCode } from './aiDeckError';

describe('AI deck errors', () => {
  it('extracts structured errors from Supabase function responses', async () => {
    const error = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
      context: new Response(JSON.stringify({ error: 'telegram_auth_invalid' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    await expect(edgeFunctionErrorCode(error)).resolves.toBe('telegram_auth_invalid');
  });

  it('explains expired Telegram sessions instead of reporting a generic AI failure', () => {
    expect(aiDeckErrorMessage('telegram_auth_invalid', true)).toContain('Telegram');
    expect(aiDeckErrorMessage('telegram_auth_invalid', true)).toContain('заново открой');
  });

  it('explains local model timeout and queue failures', () => {
    expect(aiDeckErrorMessage('local_ai_timeout', true)).toContain('Локальная модель');
    expect(aiDeckErrorMessage('local_ai_unavailable', false)).toContain('local model');
  });

  it('identifies exhausted provider allowance as a server-side outage', async () => {
    const error = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
      context: new Response(JSON.stringify({ error: 'api_key_token_limit_exceeded' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      }),
    });
    await expect(edgeFunctionErrorCode(error)).resolves.toBe('api_key_token_limit_exceeded');
    expect(aiDeckErrorMessage('api_key_token_limit_exceeded', true)).toContain('Лимит внешнего AI-провайдера');
    expect(aiDeckErrorMessage('insufficient_balance_error', false)).toContain('token allowance');
  });

  it('does not blame the prompt when the legacy production AI provider fails', () => {
    const message = aiDeckErrorMessage('deck_build_failed', true);
    expect(message).toContain('production-обработчик');
    expect(message).toContain('Запрос сохранён');
  });

  it('keeps provider and catalog errors actionable without exposing internal details', () => {
    expect(aiDeckErrorMessage('catalog_unavailable', true)).toContain('временно недоступен');
    expect(aiDeckErrorMessage('player_lookup_unavailable', true)).toContain('временно недоступен');
    expect(aiDeckErrorMessage('deck_build_failed', true)).toContain('Попробуй ещё раз');
  });
});

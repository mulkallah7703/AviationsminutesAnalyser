import { OAuthError } from "@/lib/auth/oauth-error";
import {
  ensureFreshToken as ensureInstagramToken,
  extendUnifiedLongLivedToken,
  isUnifiedToken,
  unifiedTokenShouldExtend,
} from "@/lib/providers/instagram/oauth";
import { refreshAccessToken as refreshLinkedIn } from "@/lib/providers/linkedin/oauth";
import { refreshAccessToken as refreshTikTok } from "@/lib/providers/tiktok/oauth";
import { refreshAccessToken as refreshX } from "@/lib/providers/x/oauth";
import { refreshAccessToken as refreshYouTube } from "@/lib/providers/youtube/oauth";
import { readCredentials, readTokens, saveTokens } from "@/lib/store";
import type { TokenSet } from "@/lib/providers/types";

type RefreshFn = (input: {
  credentials: Record<string, string>;
  tokens: TokenSet;
  fetchImpl?: typeof fetch;
  now?: number;
}) => Promise<TokenSet>;

const REFRESHERS: Record<string, RefreshFn | undefined> = {
  youtube: refreshYouTube,
  tiktok: refreshTikTok,
  x: refreshX,
  linkedin: refreshLinkedIn,
};

/**
 * Rotates a stored token when the provider allows it. A failed refresh keeps a still-valid token.
 * Revoked tokens are left in place so the page can show the reconnect prompt; this function does not delete them.
 */
export async function refreshConnection(input: {
  userId: string;
  platform: string;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<void> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const now = input.now ?? Date.now();
  const credentials = readCredentials(input.platform);
  const tokens = readTokens(input.userId, input.platform);
  if (!credentials || !tokens?.accessToken) return;

  if (input.platform === "instagram") {
    await refreshInstagram({ userId: input.userId, credentials, tokens, fetchImpl, now });
    return;
  }

  const refresh = REFRESHERS[input.platform];
  if (!refresh || !tokens.refreshToken) {
    if (tokens.expiresAt <= now) {
      console.error(`[analytics-refresh] ${input.platform} access token expired and the provider did not give a refresh token`);
    }
    return;
  }

  try {
    const next = await refresh({ credentials, tokens, fetchImpl, now });
    saveTokens(input.userId, input.platform, next);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (tokens.expiresAt > now) {
      console.error(`[analytics-refresh] ${input.platform} token refresh failed; keeping the current token`, message);
      return;
    }
    console.error(`[analytics-refresh] ${input.platform} token refresh failed`, message);
    throw error instanceof Error ? error : new OAuthError("refresh_failed", message);
  }
}

async function refreshInstagram(input: {
  userId: string;
  credentials: Record<string, string>;
  tokens: TokenSet;
  fetchImpl: typeof fetch;
  now: number;
}): Promise<void> {
  if (isUnifiedToken(input.tokens)) {
    if (!unifiedTokenShouldExtend(input.tokens, input.now)) {
      if (input.tokens.expiresAt <= input.now) throw new OAuthError("refresh_expired");
      return;
    }
    try {
      const next = await extendUnifiedLongLivedToken({
        credentials: input.credentials,
        tokens: input.tokens,
        fetchImpl: input.fetchImpl,
        now: input.now,
      });
      saveTokens(input.userId, "instagram", next);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (input.tokens.expiresAt > input.now) {
        console.error("[analytics-refresh] instagram long-lived extension failed; keeping the current token", message);
        return;
      }
      throw error;
    }
    return;
  }

  const fresh = await ensureInstagramToken({
    credentials: input.credentials,
    tokens: input.tokens,
    fetchImpl: input.fetchImpl,
    now: input.now,
  });
  if (fresh.refreshed) saveTokens(input.userId, "instagram", fresh.tokens);
}

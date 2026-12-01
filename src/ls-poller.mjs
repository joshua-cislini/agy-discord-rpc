/**
 * Optional, best-effort poller for Antigravity's local ConversationService
 * to enrich `{conversation}` when privacy.allowConversationTitle is enabled.
 */

export async function fetchActiveConversation(env = process.env, conversationId = '') {
  const lsAddress = String(env?.ANTIGRAVITY_LS_ADDRESS || '').trim();
  const csrfToken = String(env?.ANTIGRAVITY_CSRF_TOKEN || '').trim();
  if (!lsAddress || !csrfToken) return null;

  const headers = {
    'Content-Type': 'application/json',
    'Connect-Protocol-Version': '1',
    'x-antigravity-csrf-token': csrfToken,
  };

  try {
    if (conversationId) {
      const resp = await fetch(
        `http://${lsAddress}/product.v1.ConversationService/GetConversation`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ conversationId }),
          signal: AbortSignal.timeout(1200),
        },
      );
      if (!resp.ok) return null;
      const data = await resp.json();
      const conv = data?.conversation;
      if (!conv) return null;
      return {
        id: conv.id || conversationId,
        title: conv.annotations?.title || '',
        summary: conv.state?.summary || '',
        runState: conv.state?.runState || '',
      };
    }

    const resp = await fetch(
      `http://${lsAddress}/product.v1.ConversationService/ListConversations`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ pageSize: 1, includeArchived: false }),
        signal: AbortSignal.timeout(1200),
      },
    );
    if (!resp.ok) return null;
    const data = await resp.json();
    const conv = Array.isArray(data?.conversations) ? data.conversations[0] : null;
    if (!conv) return null;
    return {
      id: conv.id || '',
      title: conv.annotations?.title || '',
      summary: conv.state?.summary || '',
      runState: conv.state?.runState || '',
    };
  } catch {
    return null;
  }
}

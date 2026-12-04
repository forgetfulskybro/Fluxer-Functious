const {
  MAX_STICKIES,
  STICKY_DELAY,
  refreshSticky,
  deleteStickyMessage,
  clearStickyTimer,
} = require("./stickyMessages");

const MEDIA_STICKY_SOURCE = "mediachannel";
const channelLocks = new Map();

function withChannelLock(channelId, task) {
  const previous = channelLocks.get(channelId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(task);

  channelLocks.set(channelId, next);

  return next.finally(() => {
    if (channelLocks.get(channelId) === next) channelLocks.delete(channelId);
  });
}

function newStickyId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function allowedTypes(mc) {
  return [
    mc.allowAttachments && "attachments",
    mc.allowImages && "images",
    mc.allowVideos && "videos",
    mc.allowFiles && "files",
    mc.allowLinks && "links",
  ]
    .filter(Boolean)
    .join(", ");
}

function stickyContent(client, db, mc) {
  const custom =
    typeof mc.stickyText === "string" ? mc.stickyText.trim() : "";
  if (custom) return custom;

  const types =
    allowedTypes(mc) ||
    client.translate.get(db.language, "Commands.mediachannels.attachmentsOnly");

  return client.translate.get(
    db.language,
    "Commands.mediachannels.defaultStickyText",
    { types }
  );
}

async function loadStickies(client, guildId) {
  const db = await client.database.getGuild(guildId, false, true);
  return {
    db,
    list: Array.isArray(db?.stickies) ? [...db.stickies] : [],
  };
}

function findSticky(list, channelId) {
  return (
    (list ?? []).find(
      (entry) => entry && entry.channelId === channelId
    ) ?? null
  );
}

function stickySettingsChanged(before, next) {
  if (!before) return true;
  if (Boolean(before.sticky) !== Boolean(next.sticky)) return true;
  if (!next.sticky) return false;
  if ((before.stickyText ?? "") !== (next.stickyText ?? "")) return true;

  return [
    "allowAttachments",
    "allowImages",
    "allowVideos",
    "allowFiles",
    "allowLinks",
  ].some((key) => Boolean(before[key]) !== Boolean(next[key]));
}

async function syncMediaSticky(client, guildId, mc, userId) {
  if (!mc?.channelId) return { ok: false };

  const { db, list } = await loadStickies(client, guildId);
  if (!db) return { ok: false, error: "guild" };

  const index = list.findIndex(
    (entry) => entry && entry.channelId === mc.channelId
  );
  const existing = index === -1 ? null : list[index];

  if (mc.sticky && mc.stickyMessageId && mc.stickyMessageId !== existing?.stickyMessageId) {
    await deleteStickyMessage(client, guildId, {
      channelId: mc.channelId,
      stickyMessageId: mc.stickyMessageId,
    });
  }

  if (!mc.sticky) {
    if (mc.stickyMessageId) {
      await deleteStickyMessage(client, guildId, {
        channelId: mc.channelId,
        stickyMessageId: mc.stickyMessageId,
      });
    }

    if (!existing || existing.source !== MEDIA_STICKY_SOURCE) {
      return { ok: true, skipped: true };
    }

    await deleteStickyMessage(client, guildId, existing);
    clearStickyTimer(mc.channelId);

    const next = list.filter((entry) => entry.id !== existing.id);
    await client.database.updateGuild(guildId, { stickies: next });

    return { ok: true, removed: true, stickies: next };
  }

  if (existing && existing.source !== MEDIA_STICKY_SOURCE) {
    return { ok: true, sticky: existing, reused: true };
  }

  const content = stickyContent(client, db, mc);
  let sticky;

  if (existing) {
    sticky = {
      ...existing,
      type: "content",
      content,
      embedData: null,
      enabled: true,
      source: MEDIA_STICKY_SOURCE,
      updatedAt: Date.now(),
    };
    list[index] = sticky;
  } else {
    if (list.length >= MAX_STICKIES) {
      return { ok: false, error: "max" };
    }

    sticky = {
      id: newStickyId(),
      channelId: mc.channelId,
      type: "content",
      content,
      embedData: null,
      enabled: true,
      stickyMessageId: null,
      source: MEDIA_STICKY_SOURCE,
      createdBy: userId ?? null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      sendCount: 0,
      lastSentAt: null,
      repostDelayMs: STICKY_DELAY,
      mentionPolicy: "none",
    };
    list.push(sticky);
  }

  await client.database.updateGuild(guildId, { stickies: list });
  return { ok: true, sticky, stickies: list };
}

function refreshMediaSticky(client, guildId, mc, userId) {
  if (!mc?.channelId) return Promise.resolve({ ok: false });

  return withChannelLock(mc.channelId, async () => {
    const result = await syncMediaSticky(client, guildId, mc, userId);
    if (!result.ok || !result.sticky) return result;

    const posted = await refreshSticky(client, guildId, result.sticky.id);

    return {
      ...result,
      posted,
      ok: posted?.ok !== false,
      error: posted?.ok === false ? posted.error ?? "post" : result.error,
    };
  });
}

function ensureMediaSticky(client, guildId, mc, userId) {
  if (!mc?.sticky || !mc.channelId) {
    return Promise.resolve({ ok: true, skipped: true });
  }

  return withChannelLock(mc.channelId, async () => {
    const { db, list } = await loadStickies(client, guildId);
    if (!db) return { ok: false, error: "guild" };

    const existing = findSticky(list, mc.channelId);
    if (existing) {
      return { ok: true, sticky: existing, created: false };
    }

    const result = await syncMediaSticky(client, guildId, mc, userId);
    if (!result.ok || !result.sticky) return result;

    const posted = await refreshSticky(client, guildId, result.sticky.id);

    return {
      ...result,
      created: true,
      posted,
      ok: posted?.ok !== false,
      error: posted?.ok === false ? posted.error ?? "post" : undefined,
    };
  });
}

function removeMediaSticky(client, guildId, mc) {
  if (!mc?.channelId) return Promise.resolve({ ok: false });

  return withChannelLock(mc.channelId, () =>
    syncMediaSticky(client, guildId, { ...mc, sticky: false }, null)
  );
}

async function syncMediaChannelStickies(
  client,
  guildId,
  previousList,
  nextList,
  userId
) {
  const previous = new Map(
    (Array.isArray(previousList) ? previousList : [])
      .filter((mc) => mc && mc.channelId)
      .map((mc) => [mc.channelId, mc])
  );
  const next = new Map(
    (Array.isArray(nextList) ? nextList : [])
      .filter((mc) => mc && mc.channelId)
      .map((mc) => [mc.channelId, mc])
  );

  for (const [channelId, mc] of previous) {
    if (!mc.sticky) continue;

    const updated = next.get(channelId);
    if (!updated?.sticky) await removeMediaSticky(client, guildId, mc);
  }

  for (const [channelId, mc] of next) {
    if (!mc.sticky) continue;

    const before = previous.get(channelId);
    const result = stickySettingsChanged(before, mc)
      ? await refreshMediaSticky(client, guildId, mc, userId)
      : await ensureMediaSticky(client, guildId, mc, userId);

    if (result.ok === false) {
      console.error(
        `[MediaChannels] Could not sync the sticky for ${channelId}:`,
        result.error ?? result
      );
    }
  }
}

module.exports = {
  MEDIA_STICKY_SOURCE,
  stickyContent,
  syncMediaSticky,
  refreshMediaSticky,
  ensureMediaSticky,
  removeMediaSticky,
  syncMediaChannelStickies,
};

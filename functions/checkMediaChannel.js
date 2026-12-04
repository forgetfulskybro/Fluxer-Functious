const { UPVOTE, DOWNVOTE, URL_REGEX, IMAGE_EXTS, VIDEO_EXTS } = require("../commands/mediachannels");
const createThread = require("./createThread");
const { ensureMediaSticky } = require("./mediaSticky");

function extOf(filename) {
  if (!filename) return "";
  const dot = filename.lastIndexOf(".");
  return dot !== -1 ? filename.slice(dot + 1).toLowerCase() : "";
}

function attachmentAllowed(attachment, mc) {
  if (mc.allowAttachments) return true;

  const ext = extOf(attachment.filename ?? attachment.name ?? "");
  if (mc.allowImages && IMAGE_EXTS.has(ext)) return true;
  if (mc.allowVideos && VIDEO_EXTS.has(ext)) return true;
  if (mc.allowFiles  && !IMAGE_EXTS.has(ext) && !VIDEO_EXTS.has(ext)) return true;

  return false;
}

const checkMediaChannel = async function checkMediaChannel(client, message, db) {
  const mediaChannels = db.mediaChannels ?? [];
  if (mediaChannels.length === 0) return false;

  const mc = mediaChannels.find((m) => m.channelId === message.channelId);
  if (!mc) return false;

  if (message.author.id === client.user.id) return false;

  const attachments = [...(message.attachments?.values() ?? [])];
  const hasLink = mc.allowLinks && URL_REGEX.test(message.content ?? "");

  const attachmentsOk = attachments.length > 0 && attachments.every((a) => attachmentAllowed(a, mc));
  const isAllowed = attachmentsOk || hasLink;

  if (!isAllowed) {
    message.delete().catch(() => {});
    return true;
  }

  if (mc.rating) {
    message.react(UPVOTE).catch(() => {});
    setTimeout(() => message.react(DOWNVOTE).catch(() => {}), 300);
  }

  if (mc.threads) {
    const caption = mc.desc ? (message.content ?? "").trim() : "";
    createThread(message, {
      name: caption,
      description: caption,
      fallbackName: client.translate.get(db.language, "Commands.mediachannels.defaultThreadName"),
    }).catch(() => {});
  }

  if (mc.sticky) {
    ensureMediaSticky(client, message.guildId, mc, message.author.id).catch(() => {});
  }

  return false;
};

module.exports = checkMediaChannel;

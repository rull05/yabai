import { isCancelled } from '../scheduler.js'
import type { AnyMessageContent } from 'baileys'
import axios from 'axios'
import { fileTypeFromBuffer } from 'file-type'

import type { YabaiContext } from '../types/index.js'
import { isPlainObject, isPromise, isUrlValid, media } from '../utils/index.js'

interface ResponseOptions {
  caption?: string
  fileName?: string
}


async function fetchBufferFromUrl(url: string): Promise<{ buffer: Buffer; contentType: string }> {
  const resp = await axios.get(url, { responseType: 'arraybuffer' })
  return {
    buffer: Buffer.from(resp.data),
    contentType: resp.headers['content-type']?.toString() ?? '',
  }
}

async function resolveInputToBuffer(data: string | Buffer): Promise<Buffer> {
  if (typeof data !== 'string') return data

  if (data.endsWith('.m3u8')) {
    return media.convert(data, ['-c copy'], 'mp4')
  }

  const { buffer, contentType } = await fetchBufferFromUrl(data)

  if (/x-mpegURL/i.test(contentType)) {
    return media.convert(data, ['-c copy'], 'mp4')
  }

  return buffer
}

async function buildMediaResponse(
  buffer: Buffer,
  options: ResponseOptions,
): Promise<AnyMessageContent & { isResponse: true }> {
  const fileType = await fileTypeFromBuffer(buffer)
  if (!fileType) {
    throw new Error(`response(): Cannot determine file type from Buffer<${buffer.length}>`)
  }

  const { caption, fileName } = options

  // Video
  if (/^video/i.test(fileType.mime)) {
    const final = /mp4/.test(fileType.ext)
      ? buffer
      : await media.convert(buffer, ['-c copy'], 'mp4')
    return { video: final, caption, isResponse: true }
  }

  // WebP sticker
  if (/^image\/webp$/i.test(fileType.mime)) {
    return { sticker: buffer, isResponse: true }
  }

  // Image
  if (/^image/i.test(fileType.mime)) {
    return { image: buffer, caption, isResponse: true }
  }

  // Audio
  if (/^audio/i.test(fileType.mime)) {
    return { audio: buffer, mimetype: fileType.mime, isResponse: true }
  }

  // Document fallback
  const finalName = fileName ? `${fileName}.${fileType.ext}` : `file.${fileType.ext}`
  return {
    document: buffer,
    caption,
    mimetype: fileType.mime,
    fileName: finalName,
    isResponse: true,
  }
}

export function isResponse(obj: unknown): obj is AnyMessageContent {
  return isPlainObject(obj) && obj.isResponse === true
}

export async function response(
  data: string | Buffer | AnyMessageContent,
  caption?: string,
  fileName?: string,
): Promise<AnyMessageContent & { isResponse: true }> {
  // Pass through existing message content objects
  if (data && isPlainObject(data) && !Buffer.isBuffer(data)) {
    return { ...data, isResponse: true }
  }

  // Plain text (non-URL string)
  if (typeof data === 'string' && !isUrlValid(data)) {
    return { text: data, isResponse: true }
  }

  const buffer = await resolveInputToBuffer(data as string | Buffer)
  return buildMediaResponse(buffer, { caption, fileName })
}

/** Deliver handler results in order; subclasses can intercept nested replies. */
export async function sendCommandResponse(
    ctx: YabaiContext<any, any, any>,
    result: unknown,
    respond: (ctx: YabaiContext<any, any, any>, result: unknown) => Promise<void> = sendCommandResponse,
): Promise<void> {
    if (isCancelled(ctx)) return
    if (isPromise(result)) result = await result
    if (isCancelled(ctx)) return

    if (typeof result === 'string') {
        await ctx.reply({ text: result })
        return
    }

    if (Array.isArray(result)) {
        for (const item of result) {
            await respond(ctx, item)
        }
        return
    }

    if (isResponse(result)) await ctx.reply(result)
}

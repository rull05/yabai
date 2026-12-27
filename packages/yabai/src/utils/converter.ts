import { exec, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { promisify } from 'node:util'

import { fileTypeFromBuffer } from 'file-type'
import type { Logger } from '../types/index.js'

const execAsync = promisify(exec)

/* ---------------------------------- types --------------------------------- */

type AudioFormat =
  | '3g2'
  | '3gp'
  | 'aiff'
  | 'amr'
  | 'flac'
  | 'm4a'
  | 'm4r'
  | 'mka'
  | 'mp3'
  | 'ogg'
  | 'opus'
  | 'wav'
  | 'wma'

type ConversionOptions = {
  /** Output format (inferred from buffer if not provided) */
  format?: AudioFormat
  /** Custom FFmpeg arguments (overrides default presets) */
  customArgs?: string[]
  /** Output quality/bitrate (format-specific) */
  quality?: number | string
  /** Whether to delete temp files after conversion */
  cleanup?: boolean
}

type WebPConversionOptions = {
  /** Video codec (default: 'libx264') */
  videoCodec?: string
  /** Pixel format (default: 'yuv420p') */
  pixelFormat?: string
  /** Enable faststart for streaming */
  faststart?: boolean
  /** Output framerate */
  fps?: number
}

/* -------------------------- supported audio args --------------------------- */

const AUDIO_PRESETS: Record<AudioFormat, readonly string[]> = {
  '3g2': [
    '-vn',
    '-c:a',
    'libopus',
    '-b:a',
    '128k',
    '-vbr',
    'on',
    '-compression_level',
    '10',
  ],
  '3gp': [
    '-vn',
    '-c:a',
    'libopus',
    '-b:a',
    '128k',
    '-vbr',
    'on',
    '-compression_level',
    '10',
  ],
  aiff: ['-vn', '-c:a', 'pcm_s16be'],
  amr: ['-vn', '-c:a', 'libopencore_amrnb', '-ar', '8000', '-b:a', '12.2k'],
  flac: ['-vn', '-c:a', 'flac', '-compression_level', '5'],
  m4a: ['-vn', '-c:a', 'aac', '-b:a', '128k'],
  m4r: ['-vn', '-c:a', 'libfdk_aac', '-b:a', '64k'],
  mka: ['-vn', '-c:a', 'libvorbis', '-b:a', '128k'],
  mp3: ['-vn', '-c:a', 'libmp3lame', '-q:a', '2'],
  ogg: ['-vn', '-c:a', 'libvorbis', '-q:a', '3'],
  opus: [
    '-vn',
    '-c:a',
    'libopus',
    '-b:a',
    '128k',
    '-vbr',
    'on',
    '-compression_level',
    '10',
  ],
  wav: ['-vn', '-c:a', 'pcm_s16le'],
  wma: ['-vn', '-c:a', 'wmav2', '-b:a', '128k'],
}

const VIDEO_PRESETS = {
  mp4: {
    codec: 'libx264',
    pixelFormat: 'yuv420p',
    faststart: true,
    defaultFps: 30,
  },
  webm: {
    codec: 'libvpx-vp9',
    pixelFormat: 'yuv420p',
    faststart: false,
    defaultFps: 30,
  },
}

/* ---------------------------- Utility Functions ---------------------------- */

export class MediaConverter {
  /**
   * Converts a Buffer into a Readable stream
   */
  private static bufferToStream(buffer: Buffer): Readable {
    return new Readable({
      read() {
        this.push(buffer)
        this.push(null)
      },
    })
  }

  /**
   * Creates a temporary file path with optional extension
   */
  private static createTempPath(extension?: string): string {
    const filename = crypto.randomBytes(16).toString('hex')
    return join(tmpdir(), extension ? `${filename}.${extension}` : filename)
  }

  /**
   * Cleans up temporary files
   */
  private static cleanupFiles(paths: readonly string[], logger?: Pick<Logger, 'warn'>): void {
    for (const path of paths) {
      if (existsSync(path)) {
        try {
          unlinkSync(path)
        } catch (error) {
          logger?.warn({ err: error, path }, 'Failed to delete temporary media file')
        }
      }
    }
  }

  /**
   * Detects media type from buffer
   */
  static async detectMediaType(buffer: Buffer) {
    const type = await fileTypeFromBuffer(buffer)
    return {
      ext: type?.ext,
      mime: type?.mime,
      isAudio: type ? /^audio/.test(type.mime) : false,
      isVideo: type ? /^video/.test(type.mime) : false,
      isImage: type ? /^image/.test(type.mime) : false,
    }
  }

  /* ------------------------------ Core Conversion ------------------------------- */

  /**
   * Converts media buffer using FFmpeg
   */
  static async convert(
    input: Buffer | string,
    args: readonly string[],
    outputFormat: string,
    options: { cleanup?: boolean; logger?: Pick<Logger, 'debug' | 'warn'> } = { cleanup: true },
  ): Promise<Buffer> {
    const { default: ffmpeg } = await import('fluent-ffmpeg').catch(error => {
      if (error?.code === 'ERR_MODULE_NOT_FOUND') {
        throw new Error('Media conversion requires the optional fluent-ffmpeg package and FFmpeg executable', { cause: error })
      }
      throw error
    })
    const tempPath = this.createTempPath(outputFormat)
    let inputTempPath: string
    if (Buffer.isBuffer(input)) {
      inputTempPath = this.createTempPath()
      await writeFile(inputTempPath, input)
    } else {
      inputTempPath = input
    }

    try {
      return await new Promise<Buffer>((resolve, reject) => {
        const command = ffmpeg()
          .input(inputTempPath)
          .addOutputOptions([...args])
          .format(outputFormat)
          .on('start', (commandLine) => {
            options.logger?.debug({ commandLine }, 'FFmpeg command')
          })
          .on('end', async () => {
            if (!existsSync(tempPath)) {
              return reject(new Error('Conversion failed - no output file'))
            }

            try {
              const buffer = await readFile(tempPath)
              resolve(buffer)
            } catch (error) {
              reject(new Error(`Failed to read output file: ${error}`))
            }
          })
          .on('error', (error) => {
            reject(new Error(`FFmpeg error: ${error.message}`))
          })
          // .on('stderr', (stderrLine) => {
          //   console.debug(`FFmpeg stderr: ${stderrLine}`)
          // })

        command.save(tempPath)
      })
    } finally {
      if (options.cleanup) {
        this.cleanupFiles([tempPath, inputTempPath], options.logger)
      }
    }
  }

  /* ------------------------------- Audio Conversion ----------------------------- */

  /**
   * Convert media buffer to audio format
   */
  static async toAudio(
    mediaBuffer: Buffer,
    options: ConversionOptions = {},
  ): Promise<Buffer> {
    const { format, customArgs, quality, cleanup = true } = options

    let targetFormat = format
    if (!targetFormat) {
      const type = await this.detectMediaType(mediaBuffer)
      if (!type.isAudio) {
        throw new Error(`Input is not an audio file. Detected: ${type.ext}`)
      }
      targetFormat = type.ext as AudioFormat
    }

    if (!targetFormat || !AUDIO_PRESETS[targetFormat]) {
      throw new Error(`Unsupported audio format: ${targetFormat}`)
    }

    const args = customArgs || [...AUDIO_PRESETS[targetFormat]]

    if (quality !== undefined) {
      args.push('-q:a', quality.toString())
    }

    return this.convert(mediaBuffer, args, targetFormat, { cleanup })
  }

  /**
   * Get list of supported audio formats
   */
  static getSupportedAudioFormats(): AudioFormat[] {
    return Object.keys(AUDIO_PRESETS) as AudioFormat[]
  }

  /**
   * Extract audio from video
   */
  static async extractAudio(
    videoBuffer: Buffer,
    format: AudioFormat = 'mp3',
    options: Omit<ConversionOptions, 'format'> = {},
  ): Promise<Buffer> {
    const args = ['-vn', ...(AUDIO_PRESETS[format] || AUDIO_PRESETS.mp3)]

    if (options.customArgs) {
      args.push(...options.customArgs)
    }

    return this.convert(videoBuffer, args, format, {
      cleanup: options.cleanup ?? true,
    })
  }

  /* ---------------------------- WebP Conversion -------------------------------- */

  /**
   * Convert WebP buffer to MP4 video
   */
  static async webpToVideo(
    buffer: Buffer,
    options: WebPConversionOptions = {},
  ): Promise<Buffer> {
    const {
      videoCodec = VIDEO_PRESETS.mp4.codec,
      pixelFormat = VIDEO_PRESETS.mp4.pixelFormat,
      faststart = true,
      fps = VIDEO_PRESETS.mp4.defaultFps,
    } = options

    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new Error('Input must be a non-empty buffer')
    }

    const baseName = Date.now().toString()
    const inputFile = join(tmpdir(), `${baseName}.webp`)
    const gifFile = join(tmpdir(), `${baseName}.gif`)
    const outputFile = join(tmpdir(), `${baseName}.mp4`)

    try {
      writeFileSync(inputFile, buffer)

      await execAsync(`convert "${inputFile}" "${gifFile}"`)

      const ffmpegArgs = [
        '-i',
        gifFile,
        '-c:v',
        videoCodec,
        '-pix_fmt',
        pixelFormat,
        '-r',
        fps.toString(),
        '-filter:v',
        "crop='floor(in_w/2)*2:floor(in_h/2)*2'",
      ]

      if (faststart) {
        ffmpegArgs.push('-movflags', '+faststart')
      }

      ffmpegArgs.push(outputFile)

      await execAsync(`ffmpeg ${ffmpegArgs.join(' ')}`)

      const result = readFileSync(outputFile)
      return result
    } catch (error) {
      throw new Error(`WebP to video conversion failed: ${error}`)
    } finally {
      this.cleanupFiles([inputFile, gifFile, outputFile])
    }
  }

  /**
   * Convert WebP buffer to PNG image
   */
  static async webpToImage(buffer: Buffer): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      const command = spawn('convert', ['webp:-', 'png:-'])

      command.on('error', reject)

      command.stdout.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
      })

      command.on('close', (code) => {
        if (code === 0) {
          resolve(Buffer.concat(chunks))
        } else {
          reject(new Error(`ImageMagick conversion failed with code ${code}`))
        }
      })

      command.stdin.write(buffer)
      command.stdin.end()
    })
  }

  /**
   * Convert WebP buffer to multiple formats
   */
  static async convertWebP(
    buffer: Buffer,
    targetFormat: 'png' | 'jpg' | 'gif' | 'mp4',
  ): Promise<Buffer> {
    switch (targetFormat) {
      case 'png':
        return this.webpToImage(buffer)
      case 'mp4':
        return this.webpToVideo(buffer)
      case 'gif':
        return this.convert(buffer, [], 'gif')
      case 'jpg':
        return this.convert(buffer, ['-q:v', '90'], 'jpg')
      default:
        throw new Error(`Unsupported target format: ${targetFormat}`)
    }
  }
}

/* ---------------------------- Convenience API ---------------------------- */

export default MediaConverter

export const media = {
  /**
   * Convert any media to audio
   */
  toAudio: MediaConverter.toAudio.bind(MediaConverter),

  /**
   * Extract audio from video
   */
  extractAudio: MediaConverter.extractAudio.bind(MediaConverter),

  /**
   * Convert WebP to video
   */
  webpToVideo: MediaConverter.webpToVideo.bind(MediaConverter),

  /**
   * Convert WebP to image
   */
  webpToImage: MediaConverter.webpToImage.bind(MediaConverter),

  /**
   * Convert WebP to various formats
   */
  convertWebP: MediaConverter.convertWebP.bind(MediaConverter),

  /**
   * Detect media type
   */
  detect: MediaConverter.detectMediaType.bind(MediaConverter),

  /**
   * Get supported audio formats
   */
  getAudioFormats: MediaConverter.getSupportedAudioFormats.bind(MediaConverter),

  /**
   * Direct FFmpeg conversion (advanced)
   */
  convert: MediaConverter.convert.bind(MediaConverter),
}

export type { AudioFormat, ConversionOptions, WebPConversionOptions }
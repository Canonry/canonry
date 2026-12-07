import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename } from 'node:path'
import { inspectWebflowImage, WEBFLOW_MAX_IMAGE_BYTES, webflowUploadAssetRequestSchema } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { getString, requireProject, requireStringOption, stringOption } from '../cli-command-helpers.js'
import type { CliCommandSpec } from '../cli-dispatch.js'
import { CliError, parseCliInput, usageError } from '../cli-error.js'
import { printJson } from '../cli-output.js'

const usage = 'canonry webflow upload-asset <project> --file <path> [--alt <text>] [--folder <id>]'

async function readImage(path: string) {
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > WEBFLOW_MAX_IMAGE_BYTES) throw usageError('Use a regular image file of at most 4 MB.')
      const bytes = Buffer.alloc(stat.size + 1)
      let length = 0
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null)
        if (bytesRead === 0) break
        length += bytesRead
      }
      if (length !== stat.size) throw usageError('The image changed while it was read. Try again.')
      return bytes.subarray(0, length)
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (error instanceof CliError) throw error
    throw usageError('Use a readable JPEG, PNG or WebP file of at most 4 MB.')
  }
}

export const WEBFLOW_UPLOAD_ASSET_COMMAND: CliCommandSpec = {
  path: ['webflow', 'upload-asset'], usage, access: 'write', redactParseErrors: true,
  help: 'Upload a JPEG, PNG or WebP and verify it against bytes downloaded from Webflow. Uploaded assets are public.',
  options: { file: stringOption(), alt: stringOption(), folder: stringOption() },
  run: async input => {
    const command = 'webflow.upload-asset'
    const project = requireProject(input, command, usage)
    if (input.positionals.length > 1) throw usageError('Use only one Webflow project and specify the file with --file.')
    const path = requireStringOption(input, 'file', { command, usage, message: '--file is required' })
    const fileName = basename(path)
    const bytes = await readImage(path)
    if (!inspectWebflowImage(bytes, fileName)) throw usageError('Use a valid image and filename with a matching JPEG, PNG or WebP extension.')
    const body = parseCliInput(webflowUploadAssetRequestSchema, {
      fileName, dataBase64: bytes.toString('base64'), alt: getString(input.values, 'alt'), folderId: getString(input.values, 'folder'),
    }, 'Webflow image upload')
    printJson(await createApiClient().uploadWebflowAsset(project, body))
  },
}

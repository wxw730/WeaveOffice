import { OfficeConversionError, type OfficeConversionOperation } from '@weaveoffice/shared'
import type { ConversionConfig } from '@weaveoffice/office-conversion'
import { errorDetails, type ChildMessage } from './diagnostics.js'
import { executeConversion } from './task.js'

process.once('message', (request: { input: Uint8Array; operation: OfficeConversionOperation; config: ConversionConfig }) => {
  const report = (message: ChildMessage) => process.send?.(message)
  void executeConversion(request.input, request.operation, request.config, report).then(
    data => {
      report({ stage: 'outputCheck' })
      if (data.byteLength > request.config.maxOutputBytes) throw new OfficeConversionError('CONVERSION_RESOURCE_LIMIT', '转换结果超过配置的大小限制。', 413)
      process.send?.({ data }, () => process.disconnect())
    },
  ).catch((error: unknown) => {
    // Preserve domain codes, not driver stacks / source document data.
    const classified = error as { code?: unknown; message?: unknown; statusCode?: unknown }
    const code = typeof classified?.code === 'string' ? classified.code : 'CONVERSION_FAILED'
    const statusCode = error instanceof OfficeConversionError ? error.statusCode : code.endsWith('VIEW_ACCESS_DENIED') ? 403 : code.includes('TOO_LARGE') ? 413 : code.includes('FILE_INVALID') ? 400 : code === 'CONVERSION_FAILED' ? 500 : 409
    process.send?.({ details: errorDetails(error), error: { code, message: typeof classified?.message === 'string' && code !== 'CONVERSION_FAILED' ? classified.message : '文件转换失败，请稍后重试。', statusCode } }, () => process.disconnect())
  })
})

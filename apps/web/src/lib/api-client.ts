import { DocumentListsMetadataError } from '@weaveoffice/shared'

interface ApiErrorResponse {
  error?: {
    code?: string
    message?: string
  }
}

export interface ErrorPresentation {
  title: string
  message: string
}

const API_ERROR_PRESENTATIONS: Record<string, ErrorPresentation> = {
  HOST_USER_UNAVAILABLE: {
    title: '宿主登录失败',
    message: '该工号不存在或账号已停用，请确认 sys_user 中的 user_name 和 status。',
  },
  HOST_SESSION_SWITCH_REFRESH_FAILED: {
    title: '账号切换未完成',
    message: '旧会话已撤销，但协作连接更新失败。请重新点击宿主登录；若仍失败请联系管理员。',
  },
  DOCUMENT_LISTS_TOO_LARGE: {
    title: '文档列表规则过多',
    message: '文档的编号或项目符号规则超过当前限制，已停止本次操作以避免丢失格式。请精简原文件后重新导入，或联系管理员。',
  },
  DOCUMENT_LISTS_INVALID: {
    title: '文档列表数据异常',
    message: '编号或项目符号规则无法读取，已停止本次操作以避免覆盖原数据。请联系管理员，或从原文件重新导入。',
  },
  COLLABORATION_ACCESS_REFRESH_FAILED: {
    title: '操作已保存，协作权限更新未完成',
    message: '请刷新列表确认当前状态，勿重复操作。请联系管理员检查 API 到协作服务的内部连接。',
  },
  API_UNAVAILABLE: {
    title: '服务连接失败',
    message: '暂时无法连接服务，请检查服务是否已启动后重试。',
  },
  AUTHENTICATION_REQUIRED: {
    title: '登录状态已失效',
    message: '请重新登录后继续操作。',
  },
  DOCUMENT_ACCESS_DENIED: {
    title: '无法打开文档',
    message: '文档已被删除、移入回收站，或你没有访问权限。',
  },
  XLSX_EXPORT_VIEW_ACCESS_DENIED: {
    title: '无法导出表格',
    message: '当前表格包含你无权查看的工作表或单元格，无法导出。',
  },
  DOCUMENT_DELETE_DENIED: {
    title: '永久删除失败',
    message: '只有文档所有者可以永久删除回收站中的文档。',
  },
  DOCUMENT_MEMBER_ALREADY_EXISTS: {
    title: '添加成员失败',
    message: '该用户已经是文档成员。',
  },
  DOCUMENT_MEMBER_LIST_DENIED: {
    title: '无法查看成员',
    message: '文档已被删除，或你已经不再是文档成员。',
  },
  DOCUMENT_MEMBER_MANAGE_DENIED: {
    title: '无法管理成员',
    message: '只有文档所有者可以添加、修改或移除成员。',
  },
  DOCUMENT_MEMBER_NOT_FOUND: {
    title: '成员不存在',
    message: '该用户已不是文档成员，请刷新成员列表。',
  },
  DOCUMENT_MEMBER_OWNER_IMMUTABLE: {
    title: '无法修改所有者',
    message: '请先将所有权转让给其他成员，再执行此操作。',
  },
  DOCUMENT_RENAME_DENIED: {
    title: '重命名失败',
    message: '你没有权限重命名该文档，或文档已被删除。',
  },
  DOCUMENT_RESTORE_DENIED: {
    title: '恢复失败',
    message: '只有文档所有者可以恢复该文档。',
  },
  DOCUMENT_SHARE_CREATE_DENIED: {
    title: '无法创建分享链接',
    message: '只有文档所有者可以创建分享链接。',
  },
  DOCUMENT_SHARE_EXPIRES_AT_INVALID: {
    title: '有效期设置有误',
    message: '分享链接的有效期必须晚于当前时间。',
  },
  DOCUMENT_SHARE_LIST_DENIED: {
    title: '无法查看分享链接',
    message: '只有文档所有者可以查看分享链接。',
  },
  DOCUMENT_SHARE_NOT_FOUND: {
    title: '分享链接不可用',
    message: '分享链接不存在或已经过期，请联系文档所有者。',
  },
  DOCUMENT_TRASH_DENIED: {
    title: '删除失败',
    message: '只有文档所有者可以将文档移入回收站。',
  },
  DOCUMENT_OWNER_TRANSFER_TARGET_INVALID: {
    title: '所有权转让失败',
    message: '只能将所有权转让给当前文档的其他成员。',
  },
  DOCUMENT_USER_NOT_FOUND: {
    title: '未找到用户',
    message: '未找到该工号对应的注册用户，请确认工号是否正确。',
  },
  DOCUMENT_VERSION_CREATE_DENIED: {
    title: '保存版本失败',
    message: '只有拥有编辑权限的用户可以保存文档版本。',
  },
  DOCUMENT_VERSION_DELETE_DENIED: {
    title: '删除版本失败',
    message: '只有文档所有者可以删除文档版本。',
  },
  DOCUMENT_VERSION_NOT_FOUND: {
    title: '版本不存在',
    message: '该文档版本不存在或已被删除，请刷新版本列表。',
  },
  DOCUMENT_VERSION_RESTORE_DENIED: {
    title: '切换版本失败',
    message: '只有文档所有者可以切换文档版本。',
  },
  DOCUMENT_VERSION_SNAPSHOT_INVALID: {
    title: '版本内容无效',
    message: '该版本内容无效或与当前文档类型不匹配。',
  },
  USER_ID_ALREADY_REGISTERED: {
    title: '该工号已注册',
    message: '请直接登录或更换工号后重试。',
  },
  INVALID_CREDENTIALS: {
    title: '登录失败',
    message: '工号或密码不正确，请重新输入。',
  },
  DOCX_FILE_INVALID: {
    title: '无法导入文档',
    message: '请选择未损坏、未加密的 .docx 文件后重试。',
  },
  DOCX_FILE_TOO_LARGE: {
    title: '文件过大',
    message: '请选择不超过 20 MB 的 .docx 文件。',
  },
  DOCX_DOCUMENT_EMPTY: {
    title: '文档内容为空',
    message: '该文件中没有可导入的正文内容。',
  },
  DOCX_DOCUMENT_TOO_LARGE: {
    title: '文档规模过大',
    message: '该 DOCX 超过当前导入规模限制，请精简后重试。',
  },
  DOCX_EXPORT_CONTENT_EMPTY: {
    title: '暂时无法导出',
    message: '文档尚未初始化，请等待加载完成后重试。',
  },
  DOCX_EXPORT_FAILED: {
    title: '导出失败',
    message: '暂时无法生成 DOCX 文件，请稍后重试。',
  },
  DOCX_EXPORT_IMAGE_UNSUPPORTED: {
    title: '图片暂不支持导出',
    message: '文档中存在当前无法写入 DOCX 的图片，请调整图片后重试。',
  },
  DOCX_EXPORT_SCHEMA_UNSUPPORTED: {
    title: '暂时无法导出',
    message: '请重新打开文档完成数据升级后再导出。',
  },
  DOCUMENT_EXPORT_TYPE_MISMATCH: {
    title: '导出格式不匹配',
    message: '请选择与当前文档类型匹配的导出格式。',
  },
  XLS_FILE_INVALID: {
    title: '无法导入旧版表格',
    message: '请选择未损坏、未加密的 .xls 二进制工作簿；不支持仅修改扩展名的 XLSX、HTML 或 XML 文件。',
  },
  XLSX_FILE_INVALID: {
    title: '无法导入表格',
    message: '请选择未损坏、未加密的 .xlsx 文件后重试。',
  },
  XLSX_FILE_TOO_LARGE: {
    title: '文件过大',
    message: '请选择不超过 20 MB 的 .xlsx 文件。',
  },
  XLSX_WORKBOOK_EMPTY: {
    title: '表格内容为空',
    message: '该文件中没有可导入的工作表。',
  },
  XLSX_WORKBOOK_TOO_LARGE: {
    title: '表格规模过大',
    message: '该工作簿超过当前导入规模限制，请精简后重试。',
  },
  XLSX_EXPORT_CONTENT_EMPTY: {
    title: '暂时无法导出',
    message: '文档尚未初始化，请等待加载完成后重试。',
  },
  XLSX_EXPORT_FAILED: {
    title: '导出失败',
    message: '暂时无法生成 XLSX 文件，请稍后重试。',
  },
  XLSX_EXPORT_SCHEMA_UNSUPPORTED: {
    title: '暂时无法导出',
    message: '请重新打开文档完成数据升级后再导出。',
  },
}

function fallbackPresentation(status: number): ErrorPresentation {
  if (status === 400) {
    return {
      title: '提交内容有误',
      message: '请检查填写内容是否完整、格式是否正确。',
    }
  }
  if (status === 401) {
    return API_ERROR_PRESENTATIONS.AUTHENTICATION_REQUIRED
  }
  if (status === 403) {
    return {
      title: '没有操作权限',
      message: '当前账号无法执行此操作，请联系文档所有者。',
    }
  }
  if (status === 404) {
    return {
      title: '内容不存在',
      message: '请求的内容不存在，可能已经被删除。',
    }
  }
  if (status === 409) {
    return {
      title: '操作发生冲突',
      message: '数据可能已经发生变化，请刷新页面后重试。',
    }
  }
  if (status === 413) {
    return {
      title: '上传内容过大',
      message: '请选择更小的文件后重试。',
    }
  }

  return {
    title: '操作未完成',
    message: '服务暂时无法完成请求，请稍后重试。',
  }
}

export function getApiErrorPresentation(
  code: string,
  status: number,
): ErrorPresentation {
  return API_ERROR_PRESENTATIONS[code] ?? fallbackPresentation(status)
}

export function toErrorPresentation(
  error: unknown,
  fallback: ErrorPresentation,
): ErrorPresentation {
  if (error instanceof DocumentListsMetadataError) {
    return getApiErrorPresentation(error.code, 0)
  }
  return error instanceof ApiError
    ? getApiErrorPresentation(error.code, error.status)
    : fallback
}

export class ApiError extends Error {
  readonly code: string
  readonly status: number

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

export async function readApiError(response: Response): Promise<ApiError> {
  let body: ApiErrorResponse = {}

  try {
    body = (await response.json()) as ApiErrorResponse
  } catch {
    // Use a stable fallback for non-JSON proxy and network responses.
  }

  const code = body.error?.code ?? 'REQUEST_FAILED'
  const presentation = getApiErrorPresentation(code, response.status)

  return new ApiError(response.status, code, presentation.message)
}

export async function requestApi(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  try {
    return await fetch(path, {
      ...init,
      credentials: 'include',
      headers: {
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...init.headers,
      },
    })
  } catch {
    const presentation = getApiErrorPresentation('API_UNAVAILABLE', 0)
    throw new ApiError(0, 'API_UNAVAILABLE', presentation.message)
  }
}

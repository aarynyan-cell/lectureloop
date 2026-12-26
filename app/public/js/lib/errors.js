// 统一错误；额外字段用于重试与额度诊断，不包含请求正文或密钥。
export class ApiError extends Error {
  constructor(code, message, status = 0, details = {}) {
    super(message); this.code = code; this.status = status;
    Object.assign(this, details);
  }
}

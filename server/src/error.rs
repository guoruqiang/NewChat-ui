//! 后端自己产生的错误。格式与 New API 相同，浏览器用同一段代码显示原因。
use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::{Value, json};
use std::borrow::Cow;

/// 后端从不返回 401。浏览器收到 401 会清除密钥，只有 New API 才能判断密钥是否有效。
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Code {
    BadRequest,
    NotFound,
    TooLarge,
    Busy,
    StorageFull,
    // 以下发生在受理之后。
    Unreachable,
    Interrupted,
    Timeout,
    Restarted,
    StorageLost,
    ResultTooLarge,
}

impl Code {
    fn parts(self) -> (u16, &'static str, &'static str) {
        match self {
            Code::BadRequest => (400, "bad_request", "请求格式错误。"),
            Code::NotFound => (404, "not_found", "没有这个任务，可能已取走或已过期。"),
            Code::TooLarge => (413, "too_large", "请求超过了 100 MB，没有发出。请减少附件。"),
            Code::Busy => (503, "busy", "后端正忙，请求没有发出，请稍后重试。"),
            Code::StorageFull => (507, "storage_full", "后端磁盘空间不足，请求没有发出。请联系管理员。"),
            Code::Unreachable => (502, "upstream_unreachable", "后端没有连上 New API，请求没有发出。请联系管理员检查 API_UPSTREAM。"),
            Code::Interrupted => (502, "upstream_interrupted", "与 New API 的连接中断，回答没有收完。渠道可能已计费。"),
            Code::Timeout => (504, "upstream_timeout", "等待 New API 超时，已停止等待。渠道可能已计费。"),
            Code::Restarted => (502, "restarted", "后端已重启，回答没有收完。渠道可能已计费。"),
            Code::StorageLost => (507, "storage_full", "后端磁盘空间不足，回答没有收完。渠道可能已计费。"),
            Code::ResultTooLarge => (502, "too_large", "New API 的响应超过了 100 MB，没有收完。渠道可能已计费。"),
        }
    }
    pub fn status(self) -> StatusCode {
        StatusCode::from_u16(self.parts().0).expect("固定的状态码")
    }
    pub fn name(self) -> &'static str {
        self.parts().1
    }
}

#[derive(Debug)]
pub struct Failure {
    pub code: Code,
    message: Cow<'static, str>,
}

impl Failure {
    pub fn of(code: Code) -> Self {
        Failure { code, message: code.parts().2.into() }
    }
    pub fn new(code: Code, message: &'static str) -> Self {
        Failure { code, message: message.into() }
    }
    pub fn json(&self) -> Value {
        json!({ "error": { "code": self.code.name(), "type": "backend_error", "message": self.message } })
    }
}

impl IntoResponse for Failure {
    fn into_response(self) -> Response {
        // 浏览器靠这个响应头区分后端自己的回答和外层代理的回答。
        (self.code.status(), [("x-job-state", "none")], Json(self.json())).into_response()
    }
}

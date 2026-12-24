import { fromThreadMessageLike, type ThreadMessageLike } from "@assistant-ui/react";
import { expect, test, vi } from "vitest";
import { site } from "@/config/site";
import { getModelInfo } from "@/config/models";
import { supportsPdf } from "@/features/attachments/models";
import * as files from "@/lib/files";
import { modelCatalog } from "@/lib/model-catalog";
import { ApiError } from "@/lib/types";
import { login } from "@/test/chat";
import { convertMessages, disablePdf, hasFiles, pdfFallback, prepareMessages, withoutFiles } from "./convert-messages";
import { contextCharacters, contextHistory } from "./context";

function message(input: ThreadMessageLike) {
  return fromThreadMessageLike(input, "test", { type: "complete", reason: "stop" });
}

const model = "论文测试";
const MB = 1024 * 1024;
const options = { model, wired: true };
const pdf = new File(["%PDF-1.4"], "论文.pdf", { type: "application/pdf" });
const fileData = "data:application/pdf;base64," + btoa("%PDF-1.4");

async function configure(enabled: boolean, vision = true) {
  const session = await login();
  modelCatalog(session).save([{ ...getModelInfo(model), enabled: true, vision, pdf: enabled }]);
  return session;
}

const body = (name: string) => `<attachment name="${name}">\n原文\n</attachment>`;
function document(name: string, pages = 2, fileSize = pdf.size) {
  return {
    id: name, type: "document" as const, name, contentType: pdf.type, fileId: "local", fileSize,
    info: { characters: 2, pages }, status: { type: "complete" as const },
    content: [{ type: "text" as const, text: body(name) }],
  };
}

function question(...attachments: ReturnType<typeof document>[]) {
  return message({ role: "user", content: "比较", attachments });
}

test("上下文预警按实际文字计数，包含指令、项目资料和附件，排除截掉的历史、图片和思考", () => {
  const messages = [
    message({ role: "user", content: "历史上超长且本次不发送的输入" }),
    message({ role: "assistant", content: [{ type: "text", text: "答🌾" }, { type: "reasoning", text: "思考过程" }] }),
    message({ role: "user", content: [{ type: "text", text: "问题" }, { type: "image", image: "data:image/png;base64,YQ==" }],
      attachments: [document("短文.pdf")] }),
  ];
  const project = { id: "p", name: "项目", instructions: "项目指令", files: [{ name: "报告.txt", text: "末页" }] };
  const settings = { contextCount: 2, systemPrompt: "系统" };
  const history = contextHistory(messages, settings, project);
  const expected = "项目指令系统以下是项目参考资料，仅作参考。\n报告.txt\n末页答🌾问题［用户上传 img1］" + body("短文.pdf");
  expect(contextCharacters(history)).toBe([...expected].length);
  expect(contextHistory(messages, settings, { ...project, review: true })).toEqual(contextHistory(messages, settings));
});

test("引用和文件标签只计入一次，条数和任务模式决定旧附件是否进入请求", () => {
  const quote = { text: "先看这一句🌾", messageId: "answer" };
  const messages = [
    question(document("历史.pdf")),
    message({ role: "assistant", content: "上一段" }),
    message({ role: "user", content: ":nwafu-file[本次.pdf] 核对", attachments: [document("本次.pdf")], metadata: { custom: { quote } } }),
  ];
  const text = "> 先看这一句🌾\n\n@本次.pdf 核对\n" + body("本次.pdf");
  const current = contextHistory(messages, { contextCount: 1 });
  expect(current).toEqual([{ role: "user", content: text }]);
  const all = contextHistory(messages, { contextCount: 3 });
  const work = contextHistory(messages, { contextCount: 3 }, undefined, "work");
  expect(contextCharacters(current)).toBe([...text].length);
  expect(contextCharacters(all)).toBe([...("比较\n" + body("历史.pdf") + "上一段" + text)].length);
  expect(contextCharacters(work)).toBe([...("比较上一段" + text)].length);
  expect(messages[2].content[0]).toEqual({ type: "text", text: ":nwafu-file[本次.pdf] 核对" });
});

test("运行结果中的文件标签在本轮和历史均保留原文，普通输入仍解析本站标签", () => {
  const content = ':nwafu-file[本次.pdf] :nwafu-file{label="A]图.png"}';
  const output = message({ role: "user", content, metadata: { custom: { runOutput: true } } });
  const history = [question(document("不再授权.pdf")), output];
  expect(contextHistory(history, {})).toEqual([{ role: "user", content: "比较" }, { role: "user", content }]);
  const next = contextHistory([...history, message({ role: "user", content })], {});
  expect(next.slice(-2)).toEqual([{ role: "user", content }, { role: "user", content: "@本次.pdf @A]图.png" }]);
});

test("普通文件语法和其他手写指令不改写，只有本站的文件标签参与转换", () => {
  const literal = ':file[原文] :tool{label="样本" name="样本"} :file[文档]{name=离线}';
  const content = literal + ' :nwafu-file{label="A]图.png"}';
  const history = contextHistory([message({ role: "user", content })], {});
  const expected = literal + " @A]图.png";
  expect(history[0].content).toBe(expected);
  expect(contextCharacters(history)).toBe([...expected].length);
});

test("网关 413 归入 context 后仍保留原来的 PDF 体积回退条件", () => {
  const err = new ApiError("context", "请求体太大", 413);
  expect(pdfFallback(err, true)).toMatchObject({ retry: true, disable: false });
  expect(pdfFallback(err, true, true).retry).toBe(false);
  expect(pdfFallback(new ApiError("context", "上下文超限", 200), true).retry).toBe(false);
});

test("当前协议只收到文字，接入后每份 PDF 单独带备用正文，重复原件只读取一次", async () => {
  const session = await configure(true);
  const read = vi.spyOn(files, "readOriginal").mockResolvedValue(pdf);
  const messages = [question(document("甲.pdf", 50, 10 * MB), document("乙.pdf"), document("丙.pdf", 51))];
  const plain = convertMessages(messages);
  expect(plain[0].content).toBe(["比较", body("甲.pdf"), body("乙.pdf"), body("丙.pdf")].join("\n"));
  expect(await prepareMessages(messages, {}, { model })).toEqual(plain);
  expect(read).not.toHaveBeenCalled();
  const result = await prepareMessages(messages, {}, options);
  expect(hasFiles(result)).toBe(true);
  expect(result[0].content).toEqual([
    { type: "text", text: "比较" },
    { type: "file", file: { filename: "甲.pdf", file_data: fileData }, fallback: body("甲.pdf") },
    { type: "file", file: { filename: "乙.pdf", file_data: fileData }, fallback: body("乙.pdf") },
    { type: "text", text: body("丙.pdf") },
  ]);
  expect(read).toHaveBeenCalledExactlyOnceWith(session.accountId, "local");
  expect(withoutFiles(result)[0].content).toEqual(["比较", body("甲.pdf"), body("乙.pdf"), body("丙.pdf")]
    .map(text => ({ type: "text", text })));
  expect(hasFiles(withoutFiles(result))).toBe(false);
  expect(JSON.stringify(messages)).not.toMatch(/file_data|base64/);
  expect(convertMessages(messages)).toEqual(plain);
});

test("关闭、无视觉、超限、临时聊天、原件已删除或备份没有原件时只发文字", async () => {
  const read = vi.spyOn(files, "readOriginal").mockRejectedValue(new Error("原件已删除"));
  const checkText = async (attachment = document("甲.pdf")) => {
    const result = await prepareMessages([question(attachment)], {}, options);
    expect(result[0].content).toBe("比较\n" + body("甲.pdf"));
    expect(hasFiles(result)).toBe(false);
  };
  await configure(false);
  await checkText();
  await configure(true, false);
  await checkText();
  await configure(true);
  await checkText(document("甲.pdf", 1, 10 * MB + 1));
  await checkText(document("甲.pdf", 51));
  await checkText({ ...document("甲.pdf"), fileId: "" });
  expect(read).not.toHaveBeenCalled();
  await checkText();
  expect(read).toHaveBeenCalledOnce();
  expect(supportsPdf(model)).toBe(true);
});

test("整轮原件按 Base64 后的字节数限额，优先保留最新消息且不读取上下文以外的原件", async () => {
  await configure(true);
  const read = vi.spyOn(files, "readOriginal").mockResolvedValue(pdf);
  const history = ["旧.pdf", "中.pdf", "新.pdf"].map(name => question({ ...document(name), fileId: name }));
  const limit = site.maxQuestionMB;
  try {
    site.maxQuestionMB = 20 / MB; // 每份 8 字节，编码后 12 字节。
    const result = await prepareMessages(history, { contextCount: 2, systemPrompt: "简要" }, options);
    expect(result).toHaveLength(3);
    expect(result[1].content).toBe("比较\n" + body("中.pdf"));
    expect(result[2].content[1]).toMatchObject({ type: "file", file: { filename: "新.pdf" } });
    expect(read).toHaveBeenCalledTimes(1);
  } finally { site.maxQuestionMB = limit; }
});

test.each([400, 415, 413])("%i 只在带文件且尚未开始输出时允许回退，重发失败不改开关", async status => {
  const session = await configure(true);
  const catalog = modelCatalog(session);
  catalog.save([...catalog.snapshot().models, { ...getModelInfo(site.defaultModel), enabled: true, pdf: true }]);
  const error = new ApiError("server", "失败", status);
  expect(pdfFallback(error, false).retry).toBe(false);
  expect(pdfFallback(error, true, true).retry).toBe(false);
  expect(pdfFallback(new ApiError("server", "", 500), true).retry).toBe(false);
  expect(pdfFallback(new ApiError("quota", "", 400), true).retry).toBe(false);
  const decision = pdfFallback(error, true);
  expect(decision).toEqual({ retry: true, disable: status !== 413,
    notice: status === 413 ? "请求体积过大，已改用提取的文字" : "该模型不支持直接读取 PDF，已改用提取的文字" });
  expect(supportsPdf(model)).toBe(true);
  if (decision.disable) disablePdf(model, session);
  expect(supportsPdf(model)).toBe(status === 413);
  expect(supportsPdf(site.defaultModel)).toBe(true);
});

test("扫描件优先直读，禁用时只发送有文件名的前十页图片", async () => {
  await configure(true);
  vi.spyOn(files, "readOriginal").mockResolvedValue(pdf);
  const scan = {
    ...document("旧扫描.pdf"), info: { characters: 0, pages: 12, scanned: true, scanPages: 12 },
    content: Array.from({ length: 12 }, (_, i) => ({ type: "image" as const, image: "page" + i })),
  };
  const messages = [message({ role: "user", content: "", attachments: [scan] })];
  const direct = await prepareMessages(messages, {}, options);
  expect(direct[0].content).toEqual([{ type: "file", file: { filename: "旧扫描.pdf", file_data: fileData },
    fallback: expect.stringContaining("旧扫描.pdf") }]);
  await configure(false);
  const wire = await prepareMessages(messages, {}, options);
  expect(wire[0].content).toHaveLength(11);
  expect(wire[0].content[0]).toEqual({ type: "text", text: "扫描件「旧扫描.pdf」" });
  expect(wire[0].content.at(-1)).toEqual({ type: "image_url", image_url: { url: "page9" } });
});

test("关闭直读或本轮改用图片后才渲染原先直接读取的扫描件", async () => {
  await configure(true);
  vi.spyOn(files, "readOriginal").mockResolvedValue(pdf);
  const scanImages = vi.fn(async () => ({ images: ["page1", "page2"], scanBytes: 20 }));
  vi.doMock("@/features/attachments/pdf", () => ({ scanImages }));
  try {
    const scan = { ...document("直读.pdf"), info: { characters: 0, pages: 2, scanned: true } };
    const messages = [question(scan)];
    expect(hasFiles(await prepareMessages(messages, {}, options))).toBe(true);
    expect(scanImages).not.toHaveBeenCalled();
    const images = await prepareMessages(messages, {}, { ...options, forceImages: true });
    expect(images[0].content).toContainEqual({ type: "image_url", image_url: { url: "page2" } });
    expect(scanImages).toHaveBeenCalledOnce();
  } finally { vi.doUnmock("@/features/attachments/pdf"); }
});

test("将正文内的图片和附件按顺序发送，每个内容块只出现一次", () => {
  const first = "data:image/png;base64,YQ==";
  const second = "data:image/jpeg;base64,Yg==";
  const user = message({
    role: "user",
    content: [
      { type: "text", text: "对比两张图片" },
      { type: "image", image: first },
    ],
    attachments: [
      {
        id: "photo",
        type: "image",
        name: "照片.jpg",
        status: { type: "complete" },
        content: [{ type: "image", image: second, filename: "照片.jpg" }],
      },
      {
        id: "note",
        type: "document",
        name: "说明.txt",
        status: { type: "complete" },
        content: [{ type: "text", text: "拍摄日期相同" }],
      },
    ],
  });

  expect(convertMessages([user])).toEqual([{
    role: "user",
    content: [
      { type: "text", text: "对比两张图片" },
      { type: "image_url", image_url: { url: first } },
      { type: "image_url", image_url: { url: second } },
      { type: "text", text: "拍摄日期相同" },
    ],
  }]);
});

test("纯文字和文本附件合并成字符串，忽略思考过程和空回答", () => {
  const messages = [
    message({
      role: "user",
      content: "总结",
      attachments: [{
        id: "doc",
        name: "文章.pdf",
        type: "document",
        status: { type: "complete" },
        content: [{ type: "text", text: "论文摘要" }],
      }],
    }),
    message({ role: "assistant", content: [{ type: "reasoning", text: "中断" }] }),
    message({
      role: "assistant",
      content: [{ type: "reasoning", text: "思路" }, { type: "text", text: "结论" }],
    }),
  ];
  expect(convertMessages(messages, { systemPrompt: "  " })).toEqual([
    { role: "user", content: "总结\n论文摘要" },
    { role: "assistant", content: "结论" },
  ]);
});

test("只带最近指定条数的消息，系统提示词单独放在最前面", () => {
  const messages = [
    message({ role: "user", content: "问题" }),
    message({ role: "assistant", content: "回答" }),
    message({ role: "user", content: "追问" }),
  ];
  expect(convertMessages(messages, { contextCount: 2, systemPrompt: "简要作答" })).toEqual([
    { role: "system", content: "简要作答" },
    { role: "assistant", content: "回答" },
    { role: "user", content: "追问" },
  ]);
  expect(convertMessages(messages, { contextCount: 1 })).toEqual([
    { role: "user", content: "追问" },
  ]);
  expect(convertMessages(messages)).toHaveLength(3);
});

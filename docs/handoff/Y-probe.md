# Y 真实渠道探查与修改前基线

业务代码基线为 `main` 的 `5e32038`。2026-12-19 UTC 实发 **31 次**，全任务 40 次中剩余 **9 次**，全部预留给阶段 3。请求编号与本机 `test-results/probe/NN-request.json`、`NN-response.json`、`NN-client.json` 对应。前两类是脱敏请求与响应结构，第三类是实际客户端协议层或工具执行器的判定。记录目录不提交。

**修改前指定搜索失败。** #27 返回 149 字和一个有效来源，客户端也解析出了来源，随后却抛出「渠道未调用搜索工具，无法确认已联网。请换模型或关闭搜索。」其余验收场景均通过下述协议层或执行器检查。

## 探查结论

| 项目 | 请求编号 | 本轮观察 |
| --- | --- | --- |
| P1 模型 | 01 | HTTP 200，18 个模型，含 9 个 GPT-6 对话模型。端点列表未单列 Responses。 |
| P2 温度与强度 | 02–17、19–20、23–29 中的对话请求 | 两个代表均接受四档强度与 medium 下的 0.7。另有 9 次 HTTP 400 是重复请求保护，相应组合未验证。 |
| P3 先说话再调用 | 16 | 先收到 `phase: commentary` 的消息，正文由 `response.output_text.delta` 送达，随后调用 `web_run`。 |
| P4 自带搜索 | 27，另见 26、29 | 三次均没有 `web_search_call` 项或事件。三次的 annotation 事件和最终 annotations 都有 `url_citation`。 |
| P5 上下文超限 | 22 | HTTP 200，唯一流事件为 `response.failed`，错误码 `context_length_exceeded`。 |
| P6 参数错误续答 | 16–17 | 交回参数错误后，未强制再次调用，模型自行改用 `web_run.open`。 |
| P7 第四轮去工具 | 16–20 | 前三轮各有一次实际函数调用。第四轮保留调用与结果，省略工具声明，HTTP 200 completed，得到 252 字最终回答。 |
| P8 兼容接口 | 21 | HTTP 200，流中有可拼接的计算器函数参数，结束原因为 `tool_calls`。兼容接口四轮续答未验证。 |

## 修改前真实验收

主模型为 `gpt-6.3-astra`，备选模型为 `gpt-6.2-astra`。九个验收请求均为 HTTP 200。对话先用项目 `responseBody` 构造请求，再把收到的同一份 SSE 在内存中交给当前分支的 `streamResponses`。解析期间不再发请求。联网要求有正文、无失败 activity 且有搜索调用证据，只有引用时要求有效网址且客户端实际产出来源。未核实新闻内容或时效。

实发后离线比对 #23–29 的记录、`responseBody` 和实际工具循环首轮提交的请求体，七组均一致。三次联网均产出来源，未产生 activity，#27 在结束检查时抛错。复测脚本会把请求体一致性写入 `requestMatched`，不一致即判失败。

| 场景 | 编号 | 修改前结果和判据 |
| --- | --- | --- |
| 普通对话 | 23 | 通过。短问返回 37。 |
| 自动联网 | 26 | 通过。自带搜索，不传 `tool_choice`。253 字、1 个来源。 |
| 指定联网 | 27 | **失败**。服务端完成且未报错。客户端解析出 1 个来源后抛出上文所列错误。 |
| 生图 | 30 | 通过。`img1`，1 张 PNG，中心 RGB 为 (250, 0, 0)。 |
| 改图 | 31 | 通过。编辑 #30 的原始图片，返回 `img2`，1 张 PNG，中心 RGB 为 (0, 0, 251)。 |
| 62 页 PDF 文末 | 25 | 通过。第 62 页独有的随机码 `LEAF-CC04BB26` 被正确读出。 |
| 同一对话追问两次 | 23–25 | 通过。追问一返回 42，追问二连同 PDF 文末码准确复述 37 和 42。 |
| 换模型普通对话 | 28 | 通过。短问返回 37。 |
| 换模型自动联网 | 29 | 通过。155 字、1 个来源。 |

## 请求体与响应结构

以下省略工具 schema 的重复展开和回放正文。完整字段可按编号核对本机记录。所有 Responses 都是 `POST /v1/responses`，共用下列字段。除明确标出外省略温度和工具，指定强度时带 `summary: "auto"`。每个请求只发一次。

```json
{"model":"对应模型","input":[{"role":"user","content":"对应问题"}],"stream":true,"store":false,"reasoning":{"effort":"对应强度","summary":"auto"},"max_output_tokens":300}
```

### P1 模型

#01 为 `GET /v1/models`，无请求体。返回 `data[]`。各组的 `supported_endpoint_types` 如下。

| 端点列表 | 模型 ID |
| --- | --- |
| `["openai"]` | `codex-auto-review`、`gpt-5.6-luna`、`gpt-5.6-sol`、`gpt-5.6-terra` 及下表全部九个模型 |
| `["image-generation","openai"]` | `gpt-image-2`、`gpt-image-2.5-flare`、`gpt-image-2.5-sunburst`、`gpt-image-2.6-flare`、`gpt-image-2.6-sunburst` |

### P2 温度与强度

短问为「23+14？只答数字。」。下表的 200 均收到 `response.completed`。成功短问输出均为 `message.phase=final_answer`、正文 37，#04 还含 reasoning。400 均为同一种网关错误。

| 模型 | medium 不传温度 | medium 且 temperature=0.7 | 不传温度的其他强度 |
| --- | --- | --- | --- |
| gpt-6-astra | #02 200 | #03 200 | 未测 |
| gpt-6-luna | #04 200 | #05 200 | 未测 |
| gpt-6-sol | #06 200 | #07 400 | 未测 |
| gpt-6.1-sol | #08 400 | #09 400 | 未测 |
| gpt-6.1-terra | #10 400 | #11 400 | 未测 |
| gpt-6.2-astra | #17、#29 200 | #28 200 | low #16、high #19、xhigh #20 均 200 |
| gpt-6.2-sol | #12 400 | #13 400 | 未测 |
| gpt-6.3-astra | #26 200 | #23 200 | low #27、high #24、xhigh #25 均 200 |
| gpt-6.3-astra-fast | #14 400 | #15 400 | 未测 |

#07–15 均返回 `error.type=invalid_request_error`，`error.code=duplicate_request_blocked`，原文如下。

> 相同请求在 60 秒内已重复发送超过 5 次，已被前置拦截，请勿继续重复重试。

这批请求的模型或温度不同，短问完全相同。未重发已拦截的组合。脚本现已在同题达到五次时停下该批，收到重复拦截也会停止。**没有任何一条实测错误证明温度或某档强度被拒绝。** 未测或被拦截的能力维持既有行为。不要把只测过 medium 的模型限制为只可选 medium。200 表示该组合被接收，不能确认上游实际如何采样。

为给修改后复测留下预算，代表模型的无温度与四档强度复用工具、联网及追问场景，问题和历史有变化，未做相同短问的完整控制变量实验。#23、#28 均为上面的带温度短问。#24 在 #23 真实问答后加「在刚才那个数上再加 5，只答数字。」。#25 在此基础上加入 #24 的实际答复，询问前两答及附件末页 Final code，附提取的全文。

### P3 进度消息

#16 备选模型，low。问题为「先告诉我你打算怎么查，再查今天的新闻」。附 `tools:[{type:"function",...webRun}]` 和 `include:["reasoning.encrypted_content"]`，函数定义来自 `src/lib/api/search.ts`，不传 `tool_choice`。HTTP 200，完成项为 72 字的 commentary 消息和一个 `web_run(search_query)`。首条 message 在 added、done 和最终 output 中都有 `phase: "commentary"`。

完整事件次序如下，连续同类事件用次数表示。未收到 `[DONE]`。

```text
response.created
response.in_progress
response.output_item.added          message，output_index=0
response.content_part.added
response.output_text.delta         ×49
response.output_text.done
response.content_part.done
response.output_item.done
response.output_item.added          function_call，output_index=1
response.function_call_arguments.delta ×29
response.function_call_arguments.done
response.output_item.done
response.completed
```

**建议**按每轮 `output_index` 或 `item_id` 记住 message 的 phase，再把对应文字增量投递给进度区或最终回答。#20 收到的最终消息是 `final_answer`。若 phase 在 done 才到，可在确认后归类。一直没有 phase 时保留现有正文，避免丢字。此轮只记录建议，未改界面。

### P4 自带搜索

#27 主模型，low，问题为「请联网查 W3C 官网最近一条新闻，只写标题、日期并附官方来源。」。共用请求体追加以下字段。

```json
{"tools":[{"type":"web_search"}],"include":["reasoning.encrypted_content"],"tool_choice":{"type":"web_search"}}
```

#26 和 #29 都是 medium，问题为「请查 NASA 官网最新发布的一条新闻，只写标题、日期并附官方来源。」。工具字段相同，省略 `tool_choice`。均由项目已有的 `builtinSearch:true` 选项构造。未在这两次自动验收中强制制造独立搜索失败。

#27 完整事件次序如下。流式 annotation 与最终 `output[0].content[0].annotations` 各含一个 `url_citation`，合计一个有效网址。#26、#29 同样各有一个有效网址。三次都没有 `web_search_call` 项或 `response.web_search_call.*` 事件。

```text
response.created
response.in_progress
response.output_item.added
response.content_part.added
response.output_text.delta         ×12
response.output_text.annotation.added
response.output_text.done
response.content_part.done
response.output_item.done
response.completed
```

### P5 上下文超限

#22 主模型，省略 reasoning。唯一的用户内容为 `"甲乙丙丁戊己庚辛壬癸".repeat(200000)`，共 200 万字符。仅请求一次。HTTP 200，唯一事件为 `response.failed`，`response.status=failed`，无输出项。服务端错误原文如下。

```json
{"code":"context_length_exceeded","message":"Your input exceeds the context window of this model. Please adjust your input and try again."}
```

此样本没有给出模型精确上限，也未复现 HTTP 413。

### P6 与 P7 四轮工具调用

沿用 #16 的问题和模型。各轮都将上一轮实际输出移除顶层 id 后追加到 input，保留函数名、参数和调用编号，再追加 `{"type":"function_call_output","call_id":"对应真实调用编号","output":"本轮结果"}`。未使用伪造的函数调用历史。

| 编号 | 追加的结果与请求字段 | 实际响应 |
| --- | --- | --- |
| #17 第二轮 | 注入「参数无效。search_query 必须是包含 q 的对象数组。」以模拟校验失败。保留工具，medium，无 tool_choice。 | 200 completed，模型主动切换到 `web_run` 的 open 命令，含两个 ref_id。首轮参数原本可解析，此处只测错误反馈后的行为。 |
| #18 独立搜索 | `POST /v1/alpha/search`，用 #17 的真实 open 命令构造，见下。 | 200，output 长 6743 字符、results 两项、含 encrypted_output。首项字段为 type、ref_id、title。该样本没有验证带 url、snippet、domain 的搜索结果格式。 |
| #19 第三轮 | 将 #18 返回的 output 原文作为函数结果，不附加 encrypted_output。保留工具，high，`tool_choice:"required"`。 | 200 completed，返回一次 `web_run.open`，含三个 ref_id。 |
| #20 第四轮 | 交回「本次探查未执行这次检索，请根据已有信息简答，不能核实请明说，不要编造新闻。」。xhigh，无 tools、tool_choice 或 include。 | 200 completed，reasoning 之后为 `message.phase=final_answer`，252 字，无新调用。 |

#18 通过项目 `parseCommands`、`searchBody`、`readSearch` 处理，请求形状如下。没有直接下载来源网页。

```json
{"id":"随机会话编号","model":"gpt-6.2-astra","commands":{"open":[{"ref_id":"网址已隐藏"},{"ref_id":"网址已隐藏"}],"response_length":"short"},"settings":{"external_web_access":true},"input":[{"type":"message","role":"user","content":[{"type":"input_text","text":"先告诉我你打算怎么查，再查今天的新闻"}]}]}
```

### P8 兼容接口

#21 为 `POST /v1/chat/completions`。计算器函数定义由项目 `createToolRun(...).parameters()` 生成，以下缩写其参数 schema。HTTP 200，`choices[0].delta.tool_calls` 给出函数名和参数分片，拼接为 `{"a":21,"b":16,"operation":"add"}`，结束原因为 `tool_calls`。本次只验证首轮兼容接口和函数选择。

```json
{"model":"gpt-6.3-astra","messages":[{"role":"user","content":"用计算器算 21 加 16。"}],"store":false,"stream":true,"max_output_tokens":300,"max_tokens":300,"tools":[{"type":"function","function":{"name":"calculate","strict":true,"parameters":"项目计算器 schema"}}],"tool_choice":"required"}
```

## 复用范围与未验证项

- #25 用 `tests/e2e/fixtures.ts` 的 `makePdf` 在内存中生成 62 页，PDF.js 逐页提取并核对全部文本后再发。前 61 页为短句，文末码仅出现一次。覆盖文字提取和追问，不覆盖长文截断阈值、浏览器附件上传、扫描页或原件直读。
- #30、#31 给 `createToolRun.execute` 传入本地固定函数参数，经项目 `imageTask` 和 `requestImage` 实发。生成走 `/v1/images/generations`，JSON 指定 `gpt-image-2.6-flare`、白底红圆、`size:"1024x1024"`、`quality:"low"`、`n:1`。编辑走 `/v1/images/edits`，表单为同一模型、改成蓝圆的提示词和 #30 返回的 654223 字节 PNG。两次响应均为 `data[0].b64_json`。两图解码后都是 **1254×1254**，实际尺寸与生图请求有差异。核验了中心颜色，未验证模型是否主动选对图像函数、界面预览或完整构图一致性。
- 对话与图像均未走浏览器登录、设置、界面和跨域流程。P3–P7 的四轮历史由脚本组织，检查的是上游能否接受，不能据此认定修改前的自动工具循环已经支持这些行为。

## 脚本、预算和复测

仅新增 `scripts/probe.mjs` 与本说明。脚本用 Node 24 载入项目 TS 和已有本机依赖，未增加依赖。只有手动子命令允许实发，目标限定为配置的 API 根地址，不跟随重定向、不访问第三方。全任务共用忽略目录中的连续账本，独占创建请求记录并刷盘后才发送。失败和中断也占名额，已登记的 ID 不会再发。**保留原目录，不清空、不另建账本。**

阶段 1 全部已执行，以下列出已用的子命令，后续不要重跑。

| 子命令 | 次数 | 说明 |
| --- | ---: | --- |
| `models` | 1 | #01 |
| `matrix` | 14 | #02–15，七个非代表模型各两次 |
| `tools` | 5 | #16–20，四次对话加一次独立搜索 |
| `protocol` | 2 | #21–22，兼容接口与唯一一次超长输入 |
| `baseline` | 9 | #23–31，含 PDF 的追问同时核验两项 |

阶段 3 在项目根目录操作。下列第一、二条离线。确认账本仍显示 31 / 40 后，只运行一次 `retest`。复测使用相同的两个模型、相同问题和验收方法，重新生成随机文末码，最多 9 次。最后核对 #32–40 的请求、响应、客户端结论和总数。若上游失败，依赖它的场景可能没有执行，须逐项核对。完成全部场景后没有剩余实发预算。

```powershell
node scripts/probe.mjs status
node scripts/probe.mjs pdf-check
node scripts/probe.mjs retest
node scripts/probe.mjs status
```

已通过 `node --check scripts/probe.mjs`、`node scripts/probe.mjs pdf-check` 和 `./node_modules/.bin/oxlint scripts/probe.mjs --deny-warnings`。本分工不运行全仓模拟套件，修改前后总检查由统筹与 T 记录。

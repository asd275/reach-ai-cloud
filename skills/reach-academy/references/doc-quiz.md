# 文档 / Word 卷子 → 平台测验

> 身份、先问后做的铁律在 `../SKILL.md`；本分册只管一件事：**把一份看得见字的卷子，变成平台里学生能做的测验，且全程不碰平台的 Word 解析。**

## 0. 一句话流程

```
老师的文件（pdf / 扫描 / 照片 / docx）
  → 判型（文字层可用？还是只能看图？）
  → docx 先转 PDF（Word COM，实测可用）
  → 渲成页图
  → 视觉模型逐页读 → 写题稿 JSON（唯一不能自动的一步）
  → 编译体检（题数 / 公式 / 图 三数对齐）
  → 自有通道写入草稿 → 回读 → 发布
```

## 1. 为什么平台 Word 解析必须禁用

这不是偏好，是实测结论，写在 `docs/` 的测试记录里：

| 通道 | 实测结果 | 后果 |
|---|---|---|
| `import-word`（平台服务端解析 docx） | 只认 Word 公式编辑器写的 **OMML 对象**；PDF 转出的 docx 是 0 个 OMML，实测只解析出 **1 条残题**、latex=0 | 题丢一半、公式全空，交出去就是事故 |
| `tools/quiz-import.js`（upload → ai-runtime runs → apply） | 同一套平台解析，外加三个硬门槛（`paperIdentityContract`、草稿真 `paper_id`、每题必带 `points`），apply 常超 110 秒 | 桥报超时后若重放，会重复落库；静默失败难查 |
| markitdown / 任意文档转换器 | 只抽文本，公式位全是空洞，多栏卷会串行 | 题块结构错乱 |

**所以这里的规矩是硬的**：拿到 `.docx` 也不走解析，一样当"要看图的纸"处理。视觉模型读出结构，写入走我们自己的通道——这样题数、公式、选项顺序都由我们自己校验，不依赖平台猜。

## 2. 判型：五种输入，一个出口

| 老师给的东西 | 怎么变页图 | 注意 |
|---|---|---|
| PDF（文字层完好） | `pdf_quiz_pack.py pages` 直接渲 | probe 会判 A 型；文字层可用也**不抽文字**，统一按视觉读，保证口径一致 |
| PDF（公式是小图 / 文字层有洞） | 同上，2 倍分辨率 | B 型，公式必须从图上读，别信文字层 |
| 整页扫描 PDF | 同上 | C 型，唯一可信来源就是图 |
| 手机照片 / 截图 | 直接当页图用，按页序命名 `p01.jpg` | 提醒老师：别逆光、别截半边、四角要全 |
| `.docx` / `.doc` / WPS 文档 | **先转 PDF 再渲页**（见第 3 节） | 绝不用平台的 Word 解析；也不用转换器抽文字 |

判型结论要说给老师听，用一句话："这份是扫描件，我只能按图读，公式可能有个别符号要你确认。"

## 3. docx → PDF（Word COM，本机实测可用）

```powershell
$w = New-Object -ComObject Word.Application
$w.Visible = $false
$d = $w.Documents.Open("D:\卷子\期中数学.docx", $false, $true)   # 只读打开
$d.SaveAs("D:\卷子\期中数学.pdf", 17)                              # 17 = wdFormatPDF
$d.Close(0); $w.Quit()
```

- 导出后按 PDF 走第 2 节。页数、页序和 Word 里一致，这是实测的。
- COM 起不来（机器没装 Office、或被 WPS 劫持报错）→ **不要硬试**，直接请老师「另存为 PDF 发我」，或「直接拍照发我」。这两条都能继续，别因为工具缺失就答应"导不了"。
- `.doc`（老格式）、WPS 的 `.wps` 同理，先另存 PDF。
- 转换出来的 PDF 要检查：有没有丢页、公式有没有变成空白方块（截图看一眼首页和中间页）。

## 4. 页图 → 题稿（唯一不能自动化的一步）

题稿放 `<工作目录>/drafts/<卷名>.json`，卷名与文件同名（不带扩展名）。

```json
{
  "title": "高二期中联考·数学",
  "pdf": "D:/卷子/期中卷.pdf",
  "questions": [
    {
      "no": 1, "type": "single_choice", "points": 5, "_p": 1,
      "ansrc": "paper",
      "stem": "已知抛物线 $y^2=12x$ 的焦点为 $F$，则 $p$ 的值为",
      "options": ["A．$2$", "B．$3$", "C．$6$", "D．$12$"],
      "answer": ["C"],
      "analysis": "由 $2p=12$ 得 $p=6$。",
      "images": []
    }
  ]
}
```

四条写稿规则（违反等于返工）：

1. **正文里的字母、数字、符号全部进 `$...$`**：`$x^2$`、`$−2$`、`$A(1,2)$`、`$2^{15}$`、`$p=6$`；中文留在 `$...$` 外面。裸写的数字字母在页面上就是普通文本，看起来"没排版"。
2. **`ansrc` 必填**：`paper`＝抄自卷面或参考答案页；`solve`＝自己解出来的，必须双解互校。没标直接判失败。
3. **真配图才裁图**：几何体、函数图像、实验装置、卷内数据表才裁成 PNG 配图；题干文字、选项文字、公式**不许**做成图片。裁出来的图不入 JSON，写入时用 `quizInsertImages` 单独挂（见第 5 节 B），选项即图的题**不许**用 `to:'C'/'D'`——实测平台编辑器的选项编辑器不渲染 image 节点（写进去后 DOM 里是 src 为空的 <img>，naturalWidth=0，图看不见）。这类图统一挂题干末尾，并在图前用文字标注「选项 C →」「选项 D →」，按选项顺序排列。
4. **题号连续**、拉丁标点必须 ASCII（公式里出现全角"："会让 KaTeX 校验失败）。`type` 取 `single_choice` / `multiple_choice` / `short_answer`。

读页图的动作要求：一页一页读完再动笔，读完先报"这份 N 页、看到 M 题"给老师对一下，再写 JSON。题数对不上（卷面 20、你读出 17）就先查多栏错序和跨页题，别硬凑。

## 5. 写入：两条通道，都绕开平台解析

### A. 整卷批量（主通道，需要 python + fitz）

本册只负责判型和选择通道。确认走批量 PDF 通道后，继续读 `pdf-quiz.md`，命令、题稿要求、断点续跑和验收流程只在那一册维护。

### B. 少量题 / 机器没有 python（保底通道）

视觉读出题稿后，逐题走 `qz-add` 直接写测验草稿，不经过任何解析器：

```powershell
node pipeline/platform-client.js courses              # 定位课程
node pipeline/platform-client.js tree <courseId>      # 定位章节节点 id
node pipeline/platform-client.js qz-add <courseId> <nodeId> --file=drafts/<卷名>.json
node pipeline/platform-client.js qz <courseId> <nodeId>   # 回读题数与分值
node pipeline/platform-client.js publish-quiz <courseId> <nodeId>
```

题图（几何图/函数图像/装置表格）现在**可以脚本入库**，不用再让老师在编辑器里点上传。走业务层 `quizInsertImages`：

```js
const pc = require('./src/biz/platform-client.cjs');
// 先建题拿到真实 id（图必须挂在这道题上）
const { added } = await pc.quizAddQuestions(courseId, nodeId, [spec]);
// 再插图：to 省略=题干末尾（唯一可靠位置）；to:'C' 会写进选项 label 但编辑器不渲染，别用
await pc.quizInsertImages(courseId, nodeId, added[0], [
  { path: 'figs/q4-table.png', alt: '第4题四装置图' },
  { path: 'figs/q2-c.png', alt: 'Fe原子结构示意图', to: 'C' }
]);
```

**为什么必须这个顺序（踩过的坑，别再试别的写法）**：
- `mediaUpload` 返回的 objectKey 是 `tmp/quiz/...` 临时键；直接塞进 image 节点保存会报 `404 media object was not found`。
- 平台是在「把附件写进 `question_attachments` 并且保存」那一步才把 tmp 键转成 `uploads/{org}/quiz/authoring/{ws}/question/{qid}/{assetId}` 的 canonical 键；image 节点只认 canonical 键，不给就报 `400 attrs.objectKey must be a canonical objectKey`。
- 所以固定四步：建题拿 id → `mediaUpload` → 写进 `question_attachments` 保存 → 回读取 canonical → 插 image 节点保存。`quizInsertImages` 已经把四步封好。
- **两个必踩的坑（2026-01-02 化学卷实测）**：
  1. 只把图写进 `question_attachments`、没在正文插 image 节点，图存在但**页面完全不显示**（附件表和正文是两个东西，都要有）。
  2. 选项 label 里的 image 节点**平台不渲染**，只有题干末尾的图会正常加载。
- 验收必须看 DOM：`img.src` 匹配 `uploads/` 且 `naturalWidth > 0`。个数对不上就是踩了上面某个坑。
- **第三个坑（2026-01-02，表格）**：`table` 单元格里的 `inlineMath` **不渲染**——页面会露出 LaTeX 源码（如 `Fe(OH)3\mathrm`）并生成一堆 src 为空的 `<img>`。表格单元格必须写成 Unicode 文本：`Fe(OH)₃`、`NH₄Fe(SO₄)₂`、`0.1 mol·L⁻¹`、`Ksp(AgCl)`、`H—S`。判定口径：`document.querySelectorAll('img:not([src])').length` 必须为 0。
- **第四个坑（2026-01-02，卷二实测，最隐蔽）**：`quizAddQuestions` 内部会再调一次 `quizMakeQuestion`。如果先 `pc.quizMakeQuestion({...})` 把题构造好再传进去，第二次构造读到的 `stem` 是 `undefined`，**题干整段被清空**，只有后插的图还在——表现为"图全对、字全没"，接口不报错、stats 里图数和公式数都正常。已经修好：`quizAddQuestions` 遇到带 `id` + `question` 的对象直接透传。但验收口径必须补一条：**回读后逐题断言题干字数 > 0 且选项字数 > 0**，不能只看题数、图数、公式数。
- 平台前后端都接受 `image` 节点，不存在“不支持图片”这回事。

裁图留 3–5pt 余量：标签行（A.／B.／C.／D.）常常正好压在裁剪边界上，切掉半行学生就看不出哪个装置对应哪个选项。

## 6. 验收三个数，不看感觉

一条卷算通过，必须同时满足：

- **题数**：报告/spec 的题数 = 卷面题数，且 `与 spec 一致=True`；
- **题干非空**：逐题断言题干纯文本字数 > 0、选择题选项字数全部 > 0。题数对、图数对、公式数对，题干却可能是空的（见第 5 节第四个坑），这一条是唯一能拦住它的；
- **公式**：内联公式数与编译时一致，KaTeX 严格校验 `严格失败 0`；
- **图**：`quizContentStats(content)` 的 `图片` 数 = 该卷应配的图数；且每张图都要在浏览器 DOM 里看 `img.naturalWidth > 0`。只报"写入成功"不算数——`image` 节点在数据里存在、URL 却是 404，是这个环节最常见的假成功。

任一不达标，不说"传好了"，说"传到第几步、差什么"。

## 7. 故障速查

| 现象 | 原因 | 动作 |
|---|---|---|
| `等待插件超时：api` 但 `/health` 为 true | 扩展 socket 僵尸（浏览器退了连接没断） | 重启带扩展的浏览器；批量标 FAILED 可续跑 |
| `没有打开的无垠学堂教师端标签页` | 没登录或页面没开 | 让老师登录，无法代登录 |
| `JWT actor cannot manage the course`（403） | 账号不是该课 owner | 不猜不硬写，确认账号或换课 |
| `quiz module creation does not match the active draft course scope`（422） | 浏览器当前草稿课 ≠ 目标课 | 先 `add-node` 建模块，再按节点 id 导入 |
| Word COM 报错 / 卡住 | 没装 Office、被 WPS 劫持、弹窗阻塞 | 改走"老师另存 PDF / 拍照" |
| `probe` 报 C 型 | 整页扫描 | 正常，全靠视觉读，别去找文字层 |
| 题数少几道 | 多栏错序、跨页题被切 | 回页图逐页核，别用"应该差不多"交差 |

## 8. 不做清单（写死的红线）

- **不用 `import-word`**，不用 `tools/quiz-import.js` 的 upload/start/wait/apply 链路，不用 markitdown 或任何文档转换器抽文字。
- 不把题干、选项、公式做成图片；不跳过 `ansrc`。
- 不猜课程 id、章节 id、账号；落点不清就停下来问。
- 不并行跑两份卷的写入（端口只有一个，必须串行）。
- 不因为本机缺 python / 缺 Word 就说"导不了"——换保底通道或请老师转格式。

// The file names are stable links used from Markdown, Skills and the desk CLI.
export const profileFiles = [
  "01 我是谁.md",
  "02 人生阶段与大事记.md",
  "03 认知演化.md",
  "04 我现在相信什么.md",
  "05 世界观与底层原则.md",
  "06 表达与协作偏好.md",
];
const sections = [
  "个人定位",
  "个人底色",
  "核心优势与潜在局限",
  "与 AI 协作偏好",
];

export function profileFile(number = "01") {
  const name = profileFiles.find((file) => file.slice(0, 2) === number);
  if (!name) throw Error("profile [01–06 | check]");
  return name;
}

export function checkProfile(pages) {
  const missing = profileFiles.filter((name) => !pages.has(name));
  const extra = [...pages.keys()].filter(
    (name) => !profileFiles.includes(name),
  );
  if (missing.length || extra.length)
    throw Error(
      `核心中枢须保留六份固定文档。缺少「${missing.join("、")}」，额外「${extra.join("、")}」`,
    );

  for (const [name, body] of pages) {
    const [heading, ...rest] = body.trim().split(/\r?\n/);
    if (heading !== "# " + name.slice(3, -3) || !rest.join("").trim())
      throw Error(name + " 请核对标题和正文");
  }
  const body = pages.get(profileFiles[0]);
  const blocks = body.split(/^## /m);
  const intro = blocks.shift().trim();
  const valid = blocks.every((block, i) => {
    const [title, ...paragraphs] = block.split(/\r?\n/);
    return (
      title.trim() === sections[i] &&
      paragraphs.join("").trim() &&
      !/^#(?!#)|^###/m.test(block)
    );
  });
  if (intro !== "# 我是谁" || blocks.length !== sections.length || !valid)
    throw Error("01 保持四节且各有正文，依次为 " + sections.join("、"));
  if (/https?:\/\/|\]\(|^\s*>/m.test(body))
    throw Error("01 的原文链接和引文块请移入分册");
  const characters = [
    ...body.replace(/^#+ .+$/gm, "").replace(/[\s*_~`#>-]/g, ""),
  ].length;
  if (characters < 500 || characters > 800)
    throw Error(`01 正文共 ${characters} 字，请保持 500–800 字`);
  return { pages: pages.size, characters };
}

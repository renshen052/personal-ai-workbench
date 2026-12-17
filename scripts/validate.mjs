import {readFileSync, readdirSync, existsSync} from "node:fs";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import assert from "node:assert/strict";
import {root} from "../lib/local-space.mjs";
import {checkProfile} from "../lib/personal-profile.mjs";

const read = name => readFileSync(join(root,name),"utf8");
const profile = "examples/profile";
checkProfile(new Map(readdirSync(join(root,profile)).filter(f=>f.endsWith(".md")).map(f=>[f,read(join(profile,f))])));
const skills = readdirSync(join(root,".agents/skills"), {withFileTypes:true}).filter(f=>f.isDirectory());
for (const {name} of skills) {
  const skill = read(".agents/skills/"+name+"/SKILL.md");
  assert.ok(skill.startsWith("---\nname: "+name+"\ndescription: "),name);
}
const guide = read("docs/给AI的搭建指引.md").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
assert.ok(read("docs/我的个人AI工作台.html").includes(guide),"HTML 内嵌指引与独立版不一致");
for(const [,path] of read("README.md").matchAll(/\]\(([^)]+)\)/g)){
  if (!path.startsWith("https:") && !path.startsWith("#")) assert.ok(existsSync(join(root,decodeURI(path))),path);
}
if (existsSync(join(root,".git"))) {
  const git = (...args) => execFileSync("git",args,{cwd:root,encoding:"utf8"});
  const privatePaths = ["个人空间/首页.md",".local/spaces.json","private/career/notes.md",".env","personal.sqlite"];
  for(const path of privatePaths) git("check-ignore","--no-index","-q",path);
  for(const path of git("ls-files","-z").split("\0").filter(Boolean)){
    assert.doesNotMatch(path, /^(个人空间|\.local|private|\.cc-connect)\/|(^|\/)\.env|\.(sqlite.*|pem|key|toml|log)$/i);
    assert.doesNotMatch(read(path), /(?:\/Users|\/home)\/[\w.-]+\/|-----BEGIN (?:RSA |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[a-zA-Z0-9]{30,}/,path);
  }
}
console.log("示例画像、技能、两份指引、README 链接及适用的 Git 检查通过。");

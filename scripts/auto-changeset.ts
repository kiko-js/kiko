/**
 * 根据 git 提交自动生成 changeset。
 *
 * 用法：bun run scripts/auto-changeset.ts [--since <ref>] [--dry-run]
 *
 * 锚点：最近一次 "chore: release" 发布提交之后的提交才参与生成（无发布
 * 历史时退回最新 tag / 根提交）。解析 conventional commits (feat/fix/...)
 * 并按包路径分组，为每个受影响的包生成一个独立的 changeset 文件；未识别的
 * type 会被跳过。
 *
 * changesets 会把一个 changeset 的正文原样写进其中每个包的 CHANGELOG，
 * 所以"所有包共用一个 changeset"会让每个包的日志都出现其他包的改动。
 * 一个包一个 changeset 可以保证每个 CHANGELOG 只包含自己的条目。
 */

import { execFileSync, execSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"

const ROOT = execSync("git rev-parse --show-toplevel").toString().trim()

// 包路径 → 包名映射
const PACKAGE_PATHS: Record<string, string> = {
  "packages/signal": "@kikojs/signal",
  "packages/dom": "@kikojs/dom",
  "packages/router": "@kikojs/router",
  "packages/hmr": "@kikojs/hmr",
  "packages/check": "@kikojs/check",
  "packages/devtools": "@kikojs/devtools",
  "packages/testing": "@kikojs/testing",
  "packages/app": "@kikojs/app",
  "packages/cli": "@kikojs/cli",
  "packages/create-kiko": "create-kiko",
}

// conventional commit 类型 → changeset bump 级别
const BUMP_LEVELS: Record<string, "major" | "minor" | "patch"> = {
  feat: "minor",
  fix: "patch",
  refactor: "patch",
  perf: "patch",
  docs: "patch",
  style: "patch",
  test: "patch",
  chore: "patch",
  ci: "patch",
  build: "patch",
  revert: "patch",
  breaking: "minor", // v0 阶段钳到 minor,见 bumpLevel
}

interface Commit {
  hash: string
  type: string
  scope: string | null
  subject: string
  body: string
  breaking: boolean
}

function getSinceRef(): string {
  const argIdx = process.argv.indexOf("--since")
  if (argIdx !== -1 && process.argv[argIdx + 1]) {
    return process.argv[argIdx + 1]!
  }
  // 发布提交（changesets action 的 version PR commit）之后的提交才需要生成 changeset；
  // 否则旧时代的 v* tag / 无 tag 会把已发布的提交全部重扫一遍
  // Match the release commit's SUBJECT only. `git log --grep` also matches
  // commit bodies, so an ordinary commit that merely mentions `chore: release`
  // would otherwise move the anchor and hide pending changes.
  const log = execSync("git log --no-merges --format=%H%x00%s").toString()
  let releaseCommit = ""
  for (const line of log.split("\n")) {
    const [hash, subject] = line.split("\0")
    if (subject && /^chore: release\b/.test(subject)) {
      releaseCommit = hash ?? ""
      break
    }
  }
  if (releaseCommit) {
    return releaseCommit
  }
  try {
    return execSync("git describe --tags --abbrev=0").toString().trim()
  } catch {
    // No release commit and no tag: there is no earlier anchor, so scan the
    // whole history — including the root commit itself. Returning the root
    // hash would make `root..HEAD` exclude it, silently dropping package
    // changes made in a repo's initial commit.
    return "HEAD"
  }
}

function getCommits(since: string): string[] {
  const range = since === "HEAD" ? "HEAD" : `${since}..HEAD`
  const out = execSync(`git log ${range} --format="%H" --no-merges`).toString().trim()
  return out ? out.split("\n") : []
}

function parseCommit(hash: string): Commit | null {
  const raw = execSync(`git log -1 --format="%B" ${hash}`).toString().trim()
  const lines = raw.split("\n")
  const subject = lines[0] ?? ""

  // conventional commit 正则
  const match = subject.match(/^(\w+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/)
  if (!match) return null

  const [, type, scope, breakingMark, restSubject] = match
  const t = type!.toLowerCase()
  // 白名单外 type（update:、init:、拼写错误等）不参与 bump，直接跳过
  if (!(t in BUMP_LEVELS)) return null
  const body = lines.slice(1).join("\n").trim()

  // 检查 BREAKING CHANGE
  const breaking =
    breakingMark === "!" || body.includes("BREAKING CHANGE:") || body.includes("BREAKING-CHANGE:")

  return {
    hash,
    type: t,
    scope: scope ?? null,
    subject: restSubject!.trim(),
    body,
    breaking,
  }
}

function getChangedFiles(hash: string): string[] {
  // `--root` makes the root commit diff against the empty tree; without it
  // diff-tree prints nothing for a root commit, so package changes made in a
  // repo's initial commit were silently dropped from the generated changeset.
  const out = execSync(`git diff-tree --root --no-commit-id --name-only -r ${hash}`)
    .toString()
    .trim()
  // CHANGELOG.md is a release artifact (the previous release's generated
  // entry), not a package change. A standalone `fix(changelog): ...` commit
  // must not trigger a new patch release for every package whose changelog
  // happened to be rewritten.
  return out ? out.split("\n").filter(file => !file.endsWith("/CHANGELOG.md")) : []
}

function detectPackage(file: string): string | null {
  for (const [pkgPath, pkgName] of Object.entries(PACKAGE_PATHS)) {
    if (file.startsWith(pkgPath + "/")) return pkgName
  }
  return null
}

/**
 * Latest release tag (`<pkg>@<version>`) for a package that is reachable from
 * HEAD. Changesets creates these tags when it publishes, so they mark the
 * package's last shipped code even when it was first published manually.
 */
function latestReleaseTag(pkg: string): string | null {
  const out = execSync(`git tag --list "${pkg}@*" --merged HEAD --sort=-creatordate`)
    .toString()
    .trim()
  return out ? out.split("\n")[0]! : null
}

/** True when `hash` is reachable from `ref` (the ref is that commit or later). */
function isAncestor(hash: string, ref: string): boolean {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", hash, ref], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

function bumpLevel(commit: Commit): "major" | "minor" | "patch" {
  if (commit.breaking) {
    // v0 约定(0.x.y):破坏性变更升 minor 而不是 major(0.x 阶段次版本号
    // 即语义边界;semver 规定 0.x 不承诺稳定性, changesets 的 major 会直接
    // 跳 1.0.0,不符合 v0 阶段"发布不超过 minor"的发布策略)。进入 1.x 后
    // 恢复 major。
    return "minor"
  }
  return BUMP_LEVELS[commit.type] ?? "patch"
}

interface PackageChangeset {
  pkg: string
  level: "major" | "minor" | "patch"
  content: string
}

function generateChangesets(commits: Commit[]): PackageChangeset[] {
  // 按包分组，取最高 bump 级别
  const pkgBumps = new Map<string, "major" | "minor" | "patch">()
  const pkgCommits = new Map<string, Commit[]>()
  // 每个包以自己最近的发布 tag 为基线：新包首发（手动 npm publish + tag）后，
  // 其创建提交不应在下一个 release PR 里再次触发版本提升。
  const pkgTags = new Map<string, string | null>()
  function tagFor(pkg: string): string | null {
    if (!pkgTags.has(pkg)) pkgTags.set(pkg, latestReleaseTag(pkg))
    return pkgTags.get(pkg)!
  }

  for (const commit of commits) {
    const files = getChangedFiles(commit.hash)
    const pkgs = new Set(files.map(detectPackage).filter((p): p is string => p !== null))

    for (const pkg of pkgs) {
      const tag = tagFor(pkg)
      if (tag && isAncestor(commit.hash, tag)) continue
      const current = pkgBumps.get(pkg)
      const newLevel = bumpLevel(commit)
      if (!current || levelRank(newLevel) > levelRank(current)) {
        pkgBumps.set(pkg, newLevel)
      }
      const list = pkgCommits.get(pkg) ?? []
      list.push(commit)
      pkgCommits.set(pkg, list)
    }
  }

  if (pkgBumps.size === 0) return []

  // 每个包一个独立 changeset，正文只写该包自己的提交，避免 changesets 把
  // 其他包的条目复制进这个包的 CHANGELOG。
  const changesets: PackageChangeset[] = []
  for (const [pkg, level] of pkgBumps) {
    const commitsForPkg = pkgCommits.get(pkg) ?? []
    const lines: string[] = []
    for (const c of commitsForPkg) {
      const scope = c.scope ? `**${c.scope}**: ` : ""
      lines.push(`- ${scope}${c.subject} (${c.hash.slice(0, 7)})`)
    }
    changesets.push({
      pkg,
      level,
      content: `---\n"${pkg}": ${level}\n---\n\n${lines.join("\n")}\n`,
    })
  }
  return changesets
}

function levelRank(level: "major" | "minor" | "patch"): number {
  return level === "major" ? 3 : level === "minor" ? 2 : 1
}

function main() {
  const dryRun = process.argv.includes("--dry-run")
  const since = getSinceRef()
  console.log(`Scanning commits since: ${since}`)

  const commits = getCommits(since)
  if (commits.length === 0) {
    console.log("No commits found.")
    return
  }

  const parsed: Commit[] = []
  for (const hash of commits) {
    const commit = parseCommit(hash)
    if (commit) parsed.push(commit)
  }

  if (parsed.length === 0) {
    console.log("No conventional commits found.")
    return
  }

  const changesets = generateChangesets(parsed)
  if (changesets.length === 0) {
    console.log("No package changes detected.")
    return
  }

  if (dryRun) {
    console.log("--- DRY RUN ---")
    for (const { pkg, content } of changesets) {
      console.log(`# ${pkg}\n${content}`)
    }
    return
  }

  // 每个包写一个 changeset 文件
  const timestamp = Date.now()
  for (const { pkg, content } of changesets) {
    const slug = pkg.replace(/^@[^/]+\//, "")
    const filename = `auto-${slug}-${timestamp}.md`
    const filepath = join(ROOT, ".changeset", filename)
    writeFileSync(filepath, content, "utf8")
    console.log(`Changeset written to: .changeset/${filename}`)
  }
}

main()

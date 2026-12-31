import { describe, expect, it } from "bun:test"
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { makeTempDir, removeTempDir, runProcess } from "./test-helpers"

const SCRIPT = resolve(import.meta.dirname, "auto-changeset.ts")

interface CommitSpec {
  message: string
  /** Files written before committing (relative to the repo root). */
  files: Record<string, string>
  /** Optional body appended after the subject. */
  body?: string
}

/**
 * Create a throwaway git repo with the real commit structure auto-changeset
 * consumes. Returns the repo root and the commit hashes in creation order.
 */
async function createRepo(commits: CommitSpec[]): Promise<{ root: string; hashes: string[] }> {
  const root = await makeTempDir("changeset")
  await mkdir(join(root, ".changeset"), { recursive: true })
  // The script anchors on a `chore: release` commit or a tag; point it at the
  // first commit explicitly via --since in callers instead of relying on git
  // config for tags.
  git(root, ["init", "-q"])
  git(root, ["config", "user.email", "test@example.com"])
  git(root, ["config", "user.name", "Test User"])
  git(root, ["config", "commit.gpgsign", "false"])
  const hashes: string[] = []
  // Seed commit so `--since` has a stable anchor before the commits under test.
  await writeFile(join(root, "README.md"), "seed\n")
  git(root, ["add", "."])
  git(root, ["commit", "-q", "-m", "chore: initial"])
  hashes.push(revParse(root, "HEAD"))
  for (const commit of commits) {
    for (const [path, content] of Object.entries(commit.files)) {
      const full = join(root, path)
      await mkdir(join(full, ".."), { recursive: true })
      await writeFile(full, content)
    }
    git(root, ["add", "."])
    const args = ["commit", "-q", "-m", commit.message]
    if (commit.body !== undefined) args.push("-m", commit.body)
    git(root, args)
    hashes.push(revParse(root, "HEAD"))
  }
  return { root, hashes }
}

function git(cwd: string, args: string[]): void {
  const result = runProcess("git", args, { cwd })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`)
  }
}

function revParse(cwd: string, rev: string): string {
  const result = runProcess("git", ["rev-parse", rev], { cwd })
  if (result.status !== 0) throw new Error(`git rev-parse ${rev} failed: ${result.stderr}`)
  return result.stdout.trim()
}

function runChangeset(
  root: string,
  args: string[],
): { status: number | null; stdout: string; stderr: string } {
  return runProcess(process.execPath, [SCRIPT, ...args], { cwd: root })
}

async function changesetFiles(root: string): Promise<string[]> {
  try {
    return (await readdir(join(root, ".changeset"))).filter(name => name.endsWith(".md")).sort()
  } catch {
    return []
  }
}

const DOM_FEAT: CommitSpec = {
  message: "feat(dom): add cache busting",
  files: { "packages/dom/src/cache.ts": "export const cache = 1\n" },
}
const ROUTER_FIX: CommitSpec = {
  message: "fix(router): handle loader rejection",
  files: { "packages/router/src/router.ts": "export const router = 1\n" },
}
const SIGNAL_DOCS: CommitSpec = {
  message: "docs(signal): explain store",
  files: { "packages/signal/src/store.ts": "export const store = 1\n" },
}
const NEW_PACKAGES: CommitSpec[] = [
  {
    message: "feat(check): add static checker",
    files: { "packages/check/src/rules.ts": "export const rules = 1\n" },
  },
  {
    message: "feat(app): add request handler",
    files: { "packages/app/src/request-handler.ts": "export const handler = 1\n" },
  },
  {
    message: "feat(cli): add dev command",
    files: { "packages/cli/src/commands/dev.ts": "export const dev = 1\n" },
  },
  {
    message: "feat(devtools): add mcp endpoint",
    files: { "packages/devtools/src/mcp.ts": "export const mcp = 1\n" },
  },
  {
    message: "feat(testing): add mount helper",
    files: { "packages/testing/src/mount.ts": "export const mount = 1\n" },
  },
  {
    message: "feat(create-kiko): add templates",
    files: { "packages/create-kiko/templates/ssr/package.json": "{}\n" },
  },
]

describe("auto-changeset (temp git repos)", () => {
  it("groups conventional commits by package and picks the highest bump", async () => {
    const { root, hashes } = await createRepo([DOM_FEAT, ROUTER_FIX, SIGNAL_DOCS])
    try {
      const result = runChangeset(root, ["--since", hashes[0]!, "--dry-run"])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('"@kikojs/dom": minor')
      expect(result.stdout).toContain('"@kikojs/router": patch')
      expect(result.stdout).toContain('"@kikojs/signal": patch')
      expect(result.stdout).not.toContain("@kikojs/hmr")
      // No file is written in dry-run mode.
      expect(await changesetFiles(root)).toEqual([])
    } finally {
      await removeTempDir(root)
    }
  })

  it("clamps BREAKING CHANGE and `!` to minor for the v0 policy", async () => {
    const { root, hashes } = await createRepo([
      {
        message: "feat(dom): change the runtime contract",
        body: "BREAKING CHANGE: render() now returns a disposer",
        files: { "packages/dom/src/render.ts": "export const r = 1\n" },
      },
      {
        message: "fix(router)!: drop legacy history mode",
        files: { "packages/router/src/history.ts": "export const h = 1\n" },
      },
    ])
    try {
      const result = runChangeset(root, ["--since", hashes[0]!, "--dry-run"])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('"@kikojs/dom": minor')
      expect(result.stdout).toContain('"@kikojs/router": minor')
      expect(result.stdout).not.toContain("major")
    } finally {
      await removeTempDir(root)
    }
  })

  it("maps every publishable package introduced by the productivity toolchain", async () => {
    const { root, hashes } = await createRepo(NEW_PACKAGES)
    try {
      const result = runChangeset(root, ["--since", hashes[0]!, "--dry-run"])
      expect(result.status, result.stderr).toBe(0)
      for (const pkg of [
        "@kikojs/check",
        "@kikojs/app",
        "@kikojs/cli",
        "@kikojs/devtools",
        "@kikojs/testing",
        "create-kiko",
      ]) {
        expect(result.stdout).toContain(`"${pkg}": minor`)
      }
    } finally {
      await removeTempDir(root)
    }
  })

  it("keeps the highest bump when one package has both feat and fix commits", async () => {
    const { root, hashes } = await createRepo([
      {
        message: "fix(dom): patch a bug",
        files: { "packages/dom/src/a.ts": "export const a = 1\n" },
      },
      {
        message: "feat(dom): add a feature",
        files: { "packages/dom/src/b.ts": "export const b = 1\n" },
      },
      {
        message: "fix(dom): another patch",
        files: { "packages/dom/src/c.ts": "export const c = 1\n" },
      },
    ])
    try {
      const result = runChangeset(root, ["--since", hashes[0]!, "--dry-run"])
      expect(result.status, result.stderr).toBe(0)
      const domLines = result.stdout.split("\n").filter(line => line.includes('"@kikojs/dom"'))
      expect(domLines).toEqual(['"@kikojs/dom": minor'])
      expect(result.stdout).toContain("patch a bug")
      expect(result.stdout).toContain("add a feature")
    } finally {
      await removeTempDir(root)
    }
  })

  it("uses a package's latest release tag as its own baseline", async () => {
    const { root, hashes } = await createRepo([
      NEW_PACKAGES[0]!,
      NEW_PACKAGES[5]!,
      {
        message: "fix(check): fix a false positive",
        files: { "packages/check/src/rules.ts": "export const rules = 2\n" },
      },
    ])
    try {
      // Both new packages shipped at 0.1.0: check at the first commit, create-kiko
      // at the second. Only the later check fix should produce a changeset.
      git(root, ["tag", "@kikojs/check@0.1.0", hashes[1]!])
      git(root, ["tag", "create-kiko@0.1.0", hashes[2]!])
      const result = runChangeset(root, ["--since", hashes[0]!, "--dry-run"])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('"@kikojs/check": patch')
      expect(result.stdout).toContain("fix a false positive")
      expect(result.stdout).not.toContain("add static checker")
      expect(result.stdout).not.toContain("create-kiko")
    } finally {
      await removeTempDir(root)
    }
  })

  it("skips unknown commit types, non-conventional subjects and root-only changes", async () => {
    const { root, hashes } = await createRepo([
      {
        message: "update(hmr): unknown prefix",
        files: { "packages/hmr/src/a.ts": "export const a = 1\n" },
      },
      {
        message: "just a plain commit message",
        files: { "packages/hmr/src/b.ts": "export const b = 1\n" },
      },
      { message: "chore: root readme only", files: { "README.md": "changed\n" } },
      DOM_FEAT,
    ])
    try {
      const result = runChangeset(root, ["--since", hashes[0]!, "--dry-run"])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain("@kikojs/dom")
      expect(result.stdout).not.toContain("@kikojs/hmr")
      expect(result.stdout).not.toContain("unknown prefix")
      expect(result.stdout).not.toContain("plain commit message")
    } finally {
      await removeTempDir(root)
    }
  })

  it("ignores changelog-only commits so release artifacts do not trigger a release", async () => {
    const { root, hashes } = await createRepo([
      {
        message: "fix(changelog): split auto-generated changesets per package",
        files: {
          "packages/dom/CHANGELOG.md": "# Changelog\n",
          "packages/hmr/CHANGELOG.md": "# Changelog\n",
        },
      },
      {
        message: "fix(dom): real source change",
        files: {
          "packages/dom/CHANGELOG.md": "# Changelog\n",
          "packages/dom/src/flow.ts": "export const flow = 1\n",
        },
      },
    ])
    try {
      const result = runChangeset(root, ["--since", hashes[0]!, "--dry-run"])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('"@kikojs/dom": patch')
      expect(result.stdout).toContain("real source change")
      expect(result.stdout).not.toContain("@kikojs/hmr")
      expect(result.stdout).not.toContain("split auto-generated changesets")
    } finally {
      await removeTempDir(root)
    }
  })

  it("writes a valid changeset file when not in dry-run mode", async () => {
    const { root, hashes } = await createRepo([DOM_FEAT])
    try {
      const result = runChangeset(root, ["--since", hashes[0]!])
      expect(result.status, result.stderr).toBe(0)
      const files = await changesetFiles(root)
      expect(files.length).toBe(1)
      expect(files[0]).toMatch(/^auto-dom-\d+\.md$/)
      const text = await readFile(join(root, ".changeset", files[0]!), "utf8")
      expect(text).toContain('"@kikojs/dom": minor')
      expect(text).toContain("add cache busting")
      // Changeset frontmatter must be parseable: delimiter, package lines, delimiter.
      const parts = text.split("---")
      expect(parts.length).toBeGreaterThanOrEqual(3)
      expect(parts[1]).toContain('"@kikojs/dom": minor')
    } finally {
      await removeTempDir(root)
    }
  })

  it("writes one changeset per package so changelogs stay package-specific", async () => {
    const { root, hashes } = await createRepo([DOM_FEAT, ROUTER_FIX, SIGNAL_DOCS])
    try {
      const result = runChangeset(root, ["--since", hashes[0]!])
      expect(result.status, result.stderr).toBe(0)
      const files = await changesetFiles(root)
      expect(files.length).toBe(3)
      expect(files.some(f => /^auto-dom-\d+\.md$/.test(f))).toBe(true)
      expect(files.some(f => /^auto-router-\d+\.md$/.test(f))).toBe(true)
      expect(files.some(f => /^auto-signal-\d+\.md$/.test(f))).toBe(true)

      const dom = await readFile(
        join(
          root,
          ".changeset",
          files.find(f => f.includes("-dom-"))!,
        ),
        "utf8",
      )
      expect(dom).toContain('"@kikojs/dom": minor')
      expect(dom).toContain("add cache busting")
      expect(dom).not.toContain("@kikojs/router")
      expect(dom).not.toContain("@kikojs/signal")
      expect(dom).not.toContain("loader rejection")
      expect(dom).not.toContain("explain store")
    } finally {
      await removeTempDir(root)
    }
  })

  it("reports no commits / no package changes without writing anything", async () => {
    const { root, hashes } = await createRepo([
      { message: "chore: root readme only", files: { "README.md": "changed\n" } },
    ])
    try {
      const empty = runChangeset(root, ["--since", hashes[1]!, "--dry-run"])
      expect(empty.status, empty.stderr).toBe(0)
      expect(empty.stdout).toContain("No commits found.")
      expect(await changesetFiles(root)).toEqual([])

      const rootOnly = runChangeset(root, ["--since", hashes[0]!, "--dry-run"])
      expect(rootOnly.status, rootOnly.stderr).toBe(0)
      expect(rootOnly.stdout).toContain("No package changes detected.")
    } finally {
      await removeTempDir(root)
    }
  })

  it("detects package changes made in a repo's root commit (regression: diff-tree --root)", async () => {
    // A fresh repo with NO seed commit: the only commit is the initial feature.
    const root = await makeTempDir("changeset-root")
    try {
      await mkdir(join(root, ".changeset"), { recursive: true })
      git(root, ["init", "-q"])
      git(root, ["config", "user.email", "test@example.com"])
      git(root, ["config", "user.name", "Test User"])
      await mkdir(join(root, "packages/dom/src"), { recursive: true })
      await writeFile(join(root, "packages/dom/src/a.ts"), "export const a = 1\n")
      git(root, ["add", "."])
      git(root, ["commit", "-q", "-m", "feat(dom): root feature"])
      // No release commit and no tag: the fallback must scan the full history,
      // including the root commit itself.
      const result = runChangeset(root, ["--dry-run"])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('"@kikojs/dom": minor')
      expect(result.stdout).toContain("root feature")
    } finally {
      await removeTempDir(root)
    }
  })

  it("anchors on the latest chore: release commit when no --since is passed", async () => {
    const { root } = await createRepo([
      DOM_FEAT,
      {
        message: "chore: release",
        files: { "packages/dom/package.json": '{"version":"0.5.0"}\n' },
      },
      ROUTER_FIX,
    ])
    try {
      const result = runChangeset(root, ["--dry-run"])
      expect(result.status, result.stderr).toBe(0)
      // Only the router fix that landed after the release commit is scanned.
      expect(result.stdout).toContain('"@kikojs/router": patch')
      expect(result.stdout).not.toContain('"@kikojs/dom"')
    } finally {
      await removeTempDir(root)
    }
  })

  it("uses the latest tag as the anchor when there is no release commit", async () => {
    const { root, hashes } = await createRepo([DOM_FEAT, ROUTER_FIX])
    try {
      // Tag the first feature commit, then scan from that tag.
      git(root, ["tag", "v0.5.0", hashes[1]!])
      const result = runChangeset(root, ["--dry-run"])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('"@kikojs/router": patch')
      expect(result.stdout).not.toContain('"@kikojs/dom"')
    } finally {
      await removeTempDir(root)
    }
  })

  it("does not treat a commit that merely mentions a release in its body as the anchor", async () => {
    const { root } = await createRepo([
      DOM_FEAT,
      {
        message: "ci(release): tweak workflow",
        body: "The workflow used to skip creating the new chore: release PR.",
        files: { ".github/workflows/release-pr.yml": "name: Release PR\n" },
      },
    ])
    try {
      const result = runChangeset(root, ["--dry-run"])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('"@kikojs/dom": minor')
      expect(result.stdout).toContain("add cache busting")
    } finally {
      await removeTempDir(root)
    }
  })
})

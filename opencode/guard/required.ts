import { realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import type { Location } from "../location.js"
import type { PluginHooks } from "./hooks.js"

// This is server policy. Nothing in the project or its plugins opts it in or out.
const root = resolve(homedir(), "investigations")
const loader = join(root, ".opencode", "plugins", "workspace.js")
const profile = join(root, ".opencode", "opencode.json")
const instance = crypto.randomUUID()
export const required = "workspace.native"
export const denied = () => new Response(
  "Required workspace.native is missing, failed or stale. Restore the workspace loader and profile, reload OpenCode and start a new turn.",
  { status: 403 },
)
const inside = (dir: string) => {
  const path = relative(root, dir)
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)
}
function canonical(dir: string) {
  try {
    return realpathSync.native(dir)
  } catch {
    return undefined
  }
}
function protectedPath(dir: string) {
  return inside(dir) || inside(canonical(dir) ?? dir)
}
function direct(path: string) {
  const actual = canonical(path)
  return actual && relative(path, actual) === ""
}

// A disk change can revoke a live activation immediately, even before watcher
// notification. Matching files by themselves can never grant readiness.
function identity(dir: string) {
  try {
    if (!direct(dir) || relative(dirname(dir), root) || !direct(root)) return
    return [dir, profile, loader].map((file, i) => {
      const s = statSync(file, { bigint: true })
      if (!direct(file) || !(i ? s.isFile() : s.isDirectory())) throw Error()
      return [s.dev, s.ino, ...(i ? [s.ctimeNs, s.mtimeNs, s.size] : [])].join(":")
    }).join("/")
  } catch {
    return undefined
  }
}

type Lease = {
  directory: string
  generation: string
  signal: AbortSignal
  current: () => boolean
}
const active = new WeakMap<PluginHooks.Interface, () => Lease | undefined>()
const closing = new WeakMap<Location.Interface, () => void>()
export function shutdown(location: Location.Interface) {
  closing.get(location)?.()
}
export function bind(location: Location.Interface, hooks: PluginHooks.Interface) {
  if (!protectedPath(location.directory)) return
  let controller: AbortController | undefined
  let closed = false
  const revoke = () => {
    controller?.abort()
    controller = undefined
    active.delete(hooks)
  }
  closing.set(location, () => {
    closed = true
    revoke()
  })
  return {
    revoke,
    begin: () => identity(location.directory),
    activate(before: string | undefined, path: string | undefined, healthy: () => boolean) {
      if (closed || location.workspaceID || !before || !path || relative(path, loader)) return
      const next = new AbortController()
      controller = next
      const lease = {
        directory: location.directory,
        generation: instance + "/" + crypto.randomUUID(),
        signal: next.signal,
        current() {
          if (next !== controller || closed) return false
          if (healthy() && before === identity(location.directory)) return true
          revoke()
          return false
        },
      }
      active.set(hooks, () => lease)
    },
  }
}

export function capture(hooks: PluginHooks.Interface, location: Location.Ref) {
  const lease = active.get(hooks)?.()
  if (!lease && !protectedPath(location.directory)) return
  let approved: Request | undefined
  return {
    current: () => !!lease && !location.workspaceID && lease.directory === location.directory && lease.current(),
    approve: (request: Request) => { approved = request },
    approved: (request: Request) => request === approved,
    generation: lease?.generation,
    signal: lease?.signal,
  }
}

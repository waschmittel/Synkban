import type { LuaFactory } from "wasmoon";
import type { LuaLineValue } from "../schema";
import { LUA_PRELUDE } from "./luaPrelude";

export type { LuaLineValue };

export interface LuaEvalResult {
  output: string | null;
  error: string | null;
  /// Calculator mode: the values of top-level expression lines, or null.
  values: LuaLineValue[] | null;
}

const MAX_OUTPUT_CHARS = 8192;
const MAX_VALUE_CHARS = 120;
const MAX_VALUES = 500;
const MAX_MEMORY_BYTES = 16 * 1024 * 1024;
export const LUA_TIMEOUT_MSG = "Execution timed out (1.5s limit)";

/// Deterministic 32-bit FNV-1a hex hash over UTF-16 code units.
/// Matches `backend/src/pdf/code.rs::fnv1a_32_hex` so stale-output detection agrees
/// between the frontend editor and server-side PDF export.
export function hashLuaCode(code: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < code.length; i++) {
    h ^= code.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

const LUA_HARNESS = `
local _code = __user_code
__user_code = nil

local _sethook = debug and debug.sethook
local _load = load
local _pcall = pcall
local _tostring = tostring
local _type = type
local _pairs = pairs
local _ipairs = ipairs
local _unpack = table.unpack
local _pack = table.pack
local _concat = table.concat
local _sort = table.sort
local _getmetatable = getmetatable
local _floor = math.floor

io = nil
package = nil
require = nil
debug = nil
dofile = nil
loadfile = nil
os = {
  clock = os and os.clock,
  date = os and os.date,
  difftime = os and os.difftime,
  time = os and os.time,
}
load = function(chunk, chunkname, _mode, env)
  if env == nil then return _load(chunk, chunkname, "t") end
  return _load(chunk, chunkname, "t", env)
end

local MAX_BYTES = ${MAX_OUTPUT_CHARS}
local __out = {}
local __out_len = 0
local __truncated = false
local __timed_out = false

local function __append_line(line)
  if __truncated then return end
  local add = #line + (#__out > 0 and 1 or 0)
  if __out_len + add > MAX_BYTES then
    local room = MAX_BYTES - __out_len - (#__out > 0 and 1 or 0)
    if room > 0 then
      __out[#__out + 1] = line:sub(1, room)
    end
    __out[#__out + 1] = "... (truncated)"
    __truncated = true
    return
  end
  __out[#__out + 1] = line
  __out_len = __out_len + add
end

local function __fmt(v, depth, seen)
  local t = _type(v)
  if t == "string" then
    if depth > 0 then return string.format("%q", v) end
    return v
  end
  if t ~= "table" then return _tostring(v) end
  local mt = _getmetatable(v)
  if mt and mt.__tostring then return _tostring(v) end
  if depth >= 2 then return _tostring(v) end
  if seen[v] then return "{...}" end
  seen[v] = true

  local count = 0
  local is_array = true
  local max_i = 0
  for k in _pairs(v) do
    count = count + 1
    if _type(k) ~= "number" or k < 1 or _floor(k) ~= k then
      is_array = false
    elseif k > max_i then
      max_i = k
    end
  end
  if is_array and max_i ~= count then is_array = false end

  local parts = {}
  local limit = 20
  if is_array then
    for i = 1, count do
      if i > limit then
        parts[#parts + 1] = "..."
        break
      end
      parts[#parts + 1] = __fmt(v[i], depth + 1, seen)
    end
  else
    local keys = {}
    for k in _pairs(v) do keys[#keys + 1] = k end
    _sort(keys, function(a, b) return _tostring(a) < _tostring(b) end)
    for i = 1, #keys do
      if i > limit then
        parts[#parts + 1] = "..."
        break
      end
      local k = keys[i]
      local ks = _type(k) == "string" and k:match("^[A-Za-z_][A-Za-z0-9_]*$") and k or ("[" .. __fmt(k, depth + 1, seen) .. "]")
      parts[#parts + 1] = ks .. " = " .. __fmt(v[k], depth + 1, seen)
    end
  end
  seen[v] = nil
  if #parts == 0 then return "{}" end
  return "{ " .. _concat(parts, ", ") .. " }"
end

print = function(...)
  local n = select("#", ...)
  local parts = {}
  for i = 1, n do
    parts[i] = __fmt(select(i, ...), 0, {})
  end
  __append_line(_concat(parts, "\\t"))
end

do
${LUA_PRELUDE}
end

-- Calculator mode: one value per top-level line, single-line and capped.
local __vals = {}
local function __inline(v)
  local s = __fmt(v, 0, {}):gsub("\\r?\\n", "\u21B5")
  local ok, cut = _pcall(utf8.offset, s, ${MAX_VALUE_CHARS} + 1)
  if ok and cut and cut <= #s then s = s:sub(1, cut - 1) .. "\u2026" end
  return s
end
__show = function(line, ...)
  local n = select("#", ...)
  if n == 0 then return end
  local parts = {}
  for i = 1, n do parts[i] = __inline((select(i, ...))) end
  __vals[line] = _concat(parts, ", ")
end
__show_var = function(line, v)
  if v == nil or _type(v) == "function" then return end
  __vals[line] = __inline(v)
end

local function __is_eof(err)
  return err ~= nil and err:sub(-5) == "<eof>"
end

-- \`x = …\` / \`local x = …\` (one name, right side not a plain literal):
-- the name whose value the line shows.
local function __assigned(chunk)
  local name, rhs = chunk:match("^%s*local%s+([%a_][%w_]*)%s*=%s*(.-)%s*$")
  if not name then name, rhs = chunk:match("^%s*([%a_][%w_]*)%s*=%s*([^=].-)%s*$") end
  if not name or name == "local" then return nil end
  rhs = rhs:gsub("%s*%-%-[^\\n]*$", "")
  if rhs:match("^%-?%d+%.?%d*$") or rhs:match("^%-?%d*%.%d+$") or rhs:match('^"[^"\\\\]*"$') or rhs:match("^'[^'\\\\]*'$") then
    return nil
  end
  return name
end

-- Splits the code into top-level chunks the way the Lua REPL does (extend
-- while incomplete; a chunk that can't stand alone merges into the previous
-- one) and wraps expression chunks in \`__show(line, …)\`, keeping every line
-- number. Nil when the code doesn't split cleanly.
local function __calc(code)
  local lines = {}
  for l in (code .. "\\n"):gmatch("([^\\n]*)\\n") do lines[#lines + 1] = l end
  local n = #lines
  local chunks = {}
  local i, j = 1, 1
  while i <= n do
    local text = _concat(lines, "\\n", i, j)
    local pad = ("\\n"):rep(i - 1)
    local kind
    if _load(pad .. "__show(" .. j .. "," .. text .. "\\n)", "=[lua_block]", "t") then
      kind = "expr"
    else
      local ok, err = _load(pad .. text, "=[lua_block]", "t")
      if ok then
        kind = "stmt"
      else
        local _, eerr = _load(pad .. "return " .. text, "=[lua_block]", "t")
        if j < n and (__is_eof(err) or __is_eof(eerr)) then
          j = j + 1
        elseif #chunks > 0 then
          i = chunks[#chunks].i
          chunks[#chunks] = nil
        else
          return nil
        end
      end
    end
    if kind then
      chunks[#chunks + 1] = { i = i, j = j, kind = kind, text = text }
      i, j = j + 1, j + 1
    end
  end
  local out = {}
  for _, c in _ipairs(chunks) do
    if c.kind == "expr" then
      out[#out + 1] = "__show(" .. c.j .. "," .. c.text .. "\\n);"
    else
      local name = __assigned(c.text)
      out[#out + 1] = name and (c.text .. "\\n;__show_var(" .. c.j .. "," .. name .. ");") or (c.text .. "\\n")
    end
  end
  return _concat(out)
end

local function __values()
  local lines = {}
  for line in _pairs(__vals) do lines[#lines + 1] = line end
  _sort(lines)
  local out = {}
  for k = 1, math.min(#lines, ${MAX_VALUES}) do
    out[k] = lines[k] .. "\\t" .. __vals[lines[k]]
  end
  return _concat(out, "\\n")
end

if _code:match("^%s*$") then
  return { output = "", error = nil }
end

local stmt_fn, stmt_err = _load(_code, "=[lua_block]", "t")
local calc = __calc(_code)
local fn = calc and _load(calc, "=[lua_block]", "t") or stmt_fn
if not fn then
  return { output = nil, error = _tostring(stmt_err) }
end

if _sethook then
  _sethook(function()
    __timed_out = true
    error("${LUA_TIMEOUT_MSG}", 2)
  end, "", 1000000)
end

local res = _pack(_pcall(fn))

if _sethook then
  _sethook()
end

if __timed_out or not res[1] then
  local partial = #__out > 0 and _concat(__out, "\\n") or nil
  local err = __timed_out and "${LUA_TIMEOUT_MSG}" or _tostring(res[2])
  return { output = partial, error = err, values = __values() }
end

if res.n > 1 then
  local ret_parts = {}
  for i = 2, res.n do
    ret_parts[#ret_parts + 1] = __fmt(res[i], 0, {})
  end
  __append_line("=> " .. _concat(ret_parts, ", "))
end

return { output = _concat(__out, "\\n"), error = nil, values = __values() }
`;

/// `line\tvalue` rows from the harness; null when there are none.
function parseValues(raw: unknown): LuaLineValue[] | null {
  if (typeof raw !== "string" || raw === "") return null;
  return raw.split("\n").map((row) => {
    const tab = row.indexOf("\t");
    return { line: Number(row.slice(0, tab)), value: row.slice(tab + 1) };
  });
}

/// Evaluates a single Lua 5.4 snippet in a fresh, sandboxed `wasmoon` engine.
export async function evaluateLuaWithFactory(
  factory: LuaFactory,
  code: string,
): Promise<LuaEvalResult> {
  const lua = await factory.createEngine({
    openStandardLibs: true,
    injectObjects: false,
    traceAllocations: true,
  });
  try {
    lua.global.setMemoryMax(MAX_MEMORY_BYTES);
    lua.global.set("__user_code", code);
    const res = (await lua.doString(LUA_HARNESS)) as
      | { output?: string; error?: string; values?: string }
      | undefined;
    return {
      output: typeof res?.output === "string" ? res.output : null,
      error: typeof res?.error === "string" ? res.error : null,
      values: parseValues(res?.values),
    };
  } catch (err) {
    return {
      output: null,
      error: err instanceof Error ? err.message : String(err),
      values: null,
    };
  } finally {
    lua.global.close();
  }
}

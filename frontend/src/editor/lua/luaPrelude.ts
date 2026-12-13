/// Built-in helpers every Lua block can call (ADR-0028): the things plain Lua
/// lacks for card calculations. Saved outputs depend on them, so never change
/// what an existing helper returns; add new ones instead.

export interface LuaHelper {
  label: string;
  detail: string;
  doc: string;
  example: string;
}

export const LUA_HELPERS: readonly LuaHelper[] = [
  { label: "sum", detail: "sum(list | ...)", doc: "Adds up numbers.", example: "sum(4, 5, 6) → 15" },
  { label: "avg", detail: "avg(list | ...)", doc: "The average of numbers.", example: "avg({ 2, 4 }) → 3" },
  { label: "min", detail: "min(list | ...)", doc: "The smallest number.", example: "min(3, 1, 2) → 1" },
  { label: "max", detail: "max(list | ...)", doc: "The largest number.", example: "max({ 3, 1, 2 }) → 3" },
  {
    label: "round",
    detail: "round(x [, digits])",
    doc: "Rounds to `digits` decimals (default 0), halves away from zero.",
    example: "round(2.345, 2) → 2.35",
  },
  { label: "percent", detail: "percent(part, whole)", doc: "`part` as a percentage of `whole`.", example: "percent(1, 4) → 25.0" },
  {
    label: "split",
    detail: "split(text [, sep])",
    doc: "Splits text into a list at `sep`, or at whitespace when omitted.",
    example: 'split("a,b", ",") → { "a", "b" }',
  },
  { label: "trim", detail: "trim(text)", doc: "Removes leading and trailing whitespace.", example: 'trim("  hi ") → "hi"' },
  {
    label: "join",
    detail: "join(list [, sep])",
    doc: 'Joins a list into text, separated by `sep` (default ", ").',
    example: 'join({ 1, 2 }) → "1, 2"',
  },
  { label: "today", detail: "today()", doc: "Today's date as YYYY-MM-DD.", example: 'today() → "2026-12-14"' },
  {
    label: "days_between",
    detail: "days_between(from, to)",
    doc: "Days from one YYYY-MM-DD date to another.",
    example: 'days_between("2026-12-01", "2026-12-24") → 23',
  },
  {
    label: "days_until",
    detail: "days_until(date)",
    doc: "Days from today until a YYYY-MM-DD date (negative when past).",
    example: 'days_until("2026-12-24")',
  },
  {
    label: "add_days",
    detail: "add_days(date, n)",
    doc: "The YYYY-MM-DD date `n` days later (or earlier when negative).",
    example: 'add_days("2026-12-30", 3) → "2027-01-02"',
  },
];

/// Defines `LUA_HELPERS` as globals. Runs before the user's code; errors use
/// level 2 so they point at the user's line.
export const LUA_PRELUDE = `
local _type, _select, _tonumber, _tostring, _error = type, select, tonumber, tostring, error
local _floor, _tointeger, _huge = math.floor, math.tointeger, math.huge
local _concat, _date, _time = table.concat, os.date, os.time

local function nums(name, level, ...)
  local n = _select("#", ...)
  local first = ...
  local src = (n == 1 and _type(first) == "table") and first or { ... }
  local t = {}
  for i = 1, #src do
    local v = _tonumber(src[i])
    if v == nil then
      _error(name .. ": item " .. i .. " is not a number (" .. _tostring(src[i]) .. ")", level)
    end
    t[i] = v
  end
  return t
end

local function add(t)
  local s = 0
  for i = 1, #t do s = s + t[i] end
  return s
end

function sum(...)
  local s = add(nums("sum", 3, ...))
  return s
end

function avg(...)
  local t = nums("avg", 3, ...)
  if #t == 0 then _error("avg: no numbers given", 2) end
  return add(t) / #t
end

-- Called (not tail-called) from min/max: nums errors at level 4, ours at 3.
local function extreme(name, smaller, ...)
  local t = nums(name, 4, ...)
  if #t == 0 then _error(name .. ": no numbers given", 3) end
  local m = t[1]
  for i = 2, #t do
    if (t[i] < m) == smaller then m = t[i] end
  end
  return m
end

function min(...)
  local m = extreme("min", true, ...)
  return m
end

function max(...)
  local m = extreme("max", false, ...)
  return m
end

function round(x, digits)
  x = _tonumber(x)
  if x == nil then _error("round: expected a number", 2) end
  if x ~= x or x == _huge or x == -_huge then return x end
  local m = 10 ^ (digits or 0)
  local r = x >= 0 and _floor(x * m + 0.5) / m or -_floor(-x * m + 0.5) / m
  if (digits or 0) <= 0 then return _tointeger(r) or r end
  return r
end

function percent(part, whole)
  part, whole = _tonumber(part), _tonumber(whole)
  if part == nil or whole == nil then _error("percent: expected two numbers", 2) end
  return part / whole * 100
end

function trim(s)
  if _type(s) ~= "string" then _error("trim: expected text", 2) end
  return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end

function split(s, sep)
  if _type(s) ~= "string" then _error("split: expected text", 2) end
  local out = {}
  if sep == nil then
    for w in s:gmatch("%S+") do out[#out + 1] = w end
    return out
  end
  if _type(sep) ~= "string" or sep == "" then _error("split: separator must be non-empty text", 2) end
  local i = 1
  while true do
    local a, b = s:find(sep, i, true)
    if not a then break end
    out[#out + 1] = s:sub(i, a - 1)
    i = b + 1
  end
  out[#out + 1] = s:sub(i)
  return out
end

function join(t, sep)
  if _type(t) ~= "table" then _error("join: expected a list", 2) end
  local parts = {}
  for i = 1, #t do parts[i] = _tostring(t[i]) end
  return _concat(parts, sep or ", ")
end

function today() return _date("%Y-%m-%d") end

-- The date's noon (daylight-saving shifts never move it), or nil.
local function day(d)
  if _type(d) ~= "string" then return nil end
  local y, m, dd = d:match("^(%d%d%d%d)%-(%d%d)%-(%d%d)$")
  if not y then return nil end
  return _time({ year = _tonumber(y), month = _tonumber(m), day = _tonumber(dd), hour = 12 })
end

local function bad_date(name, d)
  _error(name .. ': expected a date like "2026-12-24", got ' .. _tostring(d), 3)
end

function days_between(a, b)
  local ta, tb = day(a), day(b)
  if not ta then bad_date("days_between", a) end
  if not tb then bad_date("days_between", b) end
  return _floor((tb - ta) / 86400 + 0.5)
end

function days_until(d)
  local td = day(d)
  if not td then bad_date("days_until", d) end
  return _floor((td - day(today())) / 86400 + 0.5)
end

function add_days(d, n)
  local td = day(d)
  if not td then bad_date("add_days", d) end
  n = _tonumber(n)
  if n == nil then _error("add_days: expected a number of days", 2) end
  return _date("%Y-%m-%d", td + _floor(n) * 86400)
end
`;

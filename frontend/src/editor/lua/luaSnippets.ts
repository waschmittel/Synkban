/// Ready-made Lua snippets for the snippet picker (ADR-0028), appended to the
/// end of the current block, Lua basics listed first. Short (≤ 6 lines),
/// `local` names only, each Lua concept taught once; Calculations select the
/// value to type over.

export type LuaSnippetGroup = "Calculations" | "Lua basics";

export interface LuaSnippet {
  /// Short name shown in the picker, e.g. "Split a bill".
  label: string;
  /// One line for the picker, e.g. "Per person, with tip".
  description: string;
  group: LuaSnippetGroup;
  /// The code inserted (no trailing newline).
  code: string;
  /// Calculations only: the text selected after insertion so the user types
  /// over it (first occurrence in `code`).
  select?: string;
}

const lines = (...l: string[]) => l.join("\n");

export const LUA_SNIPPETS: readonly LuaSnippet[] = [
  {
    label: "Coming from JS or Python",
    description: "~=, .., and / or / not; no +=",
    group: "Lua basics",
    code: lines(
      "1 ~= 2 -- not !=",
      '"a" .. "b" -- not +',
      "local x = 1",
      "x = x + 1 -- no += or ++",
      "true and not false -- not && and !",
    ),
  },
  {
    label: "Text",
    description: "Length, upper case, part of a text",
    group: "Lua basics",
    code: lines('local city = "Amsterdam"', "#city", "city:upper()", "city:sub(1, 3)"),
  },
  {
    label: "Lists",
    description: "Read, add, count items",
    group: "Lua basics",
    code: lines('local fruits = { "apple", "pear" }', "fruits[1] -- lists start at 1", 'table.insert(fruits, "kiwi")', "#fruits"),
  },
  {
    label: "Records",
    description: "Named fields, looping with pairs",
    group: "Lua basics",
    code: lines(
      'local item = { name = "Desk", price = 250 }',
      "item.name",
      "item.price * 2",
      "for key, value in pairs(item) do print(key, value) end",
    ),
  },
  {
    label: "If, elseif, else",
    description: "Choose by condition",
    group: "Lua basics",
    code: lines(
      "local score = 72",
      'if score >= 90 then print("A")',
      'elseif score >= 70 then print("B")',
      'else print("C") end',
    ),
  },
  {
    label: "Loops",
    description: "for, ipairs, while",
    group: "Lua basics",
    code: lines(
      "for i = 1, 3 do print(i) end",
      'for _, fruit in ipairs({ "apple", "pear" }) do print(fruit) end',
      "local n = 1",
      "while n < 100 do n = n * 2 end",
      "n",
    ),
  },
  {
    label: "Functions",
    description: "Define, return, call",
    group: "Lua basics",
    code: lines("local function area(w, h)", "  return w * h", "end", "area(3, 4)"),
  },
  {
    label: "Nil and defaults",
    description: "No value is nil; or gives a default",
    group: "Lua basics",
    code: lines("local discount", "discount == nil", "discount or 0"),
  },
  {
    label: "Total and average",
    description: "Sum and average of a list",
    group: "Calculations",
    code: lines("local amounts = { 120, 80, 45.5 }", "sum(amounts)", "round(avg(amounts), 2)"),
    select: "120, 80, 45.5",
  },
  {
    label: "Tax and discount",
    description: "Net price plus 19 % tax, minus 10 %",
    group: "Calculations",
    code: lines("local net = 49.90", "local gross = round(net * 1.19, 2)", "round(gross * 0.9, 2)"),
    select: "49.90",
  },
  {
    label: "Split a bill",
    description: "Per person, with 10 % tip",
    group: "Calculations",
    code: lines("local bill, people = 86.40, 4", "round(bill * 1.1 / people, 2)"),
    select: "86.40",
  },
  {
    label: "Days until a date",
    description: "Days left, and a date two weeks later",
    group: "Calculations",
    code: lines('local deadline = "2027-03-31"', "days_until(deadline)", "add_days(deadline, 14)"),
    select: "2027-03-31",
  },
  {
    label: "Percent change",
    description: "From an old to a new value",
    group: "Calculations",
    code: lines("local old, new = 80, 98", "round(percent(new - old, old), 1)"),
    select: "80, 98",
  },
  {
    label: "Convert units",
    description: "°C to °F, km to miles",
    group: "Calculations",
    code: lines("local celsius, km = 21, 10", "celsius * 9 / 5 + 32", "round(km / 1.609344, 2)"),
    select: "21, 10",
  },
  {
    label: "Add up times",
    description: "Durations like 1:30 + 0:45, as h:mm",
    group: "Calculations",
    code: lines(
      "local minutes = 0",
      'for _, t in ipairs({ "1:30", "0:45" }) do',
      '  local h, m = t:match("(%d+):(%d+)")',
      "  minutes = minutes + h * 60 + m",
      "end",
      'minutes // 60 .. ":" .. ("0" .. minutes % 60):sub(-2)',
    ),
    select: '"1:30", "0:45"',
  },
  {
    label: "Print a table",
    description: "Aligned names and amounts (string.format)",
    group: "Calculations",
    code: lines(
      'for _, row in ipairs({ { "Rent", 950 }, { "Food", 320.5 } }) do',
      '  print(string.format("%-6s %8.2f", row[1], row[2]))',
      "end",
    ),
    select: '{ "Rent", 950 }, { "Food", 320.5 }',
  },
];

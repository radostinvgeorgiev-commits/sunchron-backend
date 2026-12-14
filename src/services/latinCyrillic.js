// Bulgarian typed in Latin letters, read as Cyrillic for the word check only
// („ISKAM DA PATI MEIL DO MEN“ → „искам да пати меил до мен“, „poshtata“ →
// „пощата“, „sybitie“ → „събитие“). „y“ after a vowel is „й“ („meyl“),
// elsewhere „ъ“.
const LATIN_GROUPS = [
  ["sht", "щ"],
  ["sh", "ш"],
  ["ch", "ч"],
  ["zh", "ж"],
  ["ts", "ц"],
  ["yu", "ю"],
  ["ju", "ю"],
  ["ya", "я"],
  ["ja", "я"],
];
const LATIN_LETTERS = Object.freeze({
  a: "а", b: "б", c: "ц", d: "д", e: "е", f: "ф", g: "г", h: "х", i: "и",
  j: "й", k: "к", l: "л", m: "м", n: "н", o: "о", p: "п", q: "я", r: "р",
  s: "с", t: "т", u: "у", v: "в", w: "в", x: "кс", z: "з",
});
const VOWELS = new Set(["a", "e", "i", "o", "u"]);

export function latinToCyrillic(text) {
  const value = String(text || "").toLowerCase();
  let result = "";
  for (let index = 0; index < value.length; ) {
    const group = LATIN_GROUPS.find(([latin]) => value.startsWith(latin, index));
    if (group) {
      result += group[1];
      index += group[0].length;
      continue;
    }
    const letter = value[index];
    if (letter === "y") result += VOWELS.has(value[index - 1]) ? "й" : "ъ";
    else result += LATIN_LETTERS[letter] || letter;
    index += 1;
  }
  return result;
}

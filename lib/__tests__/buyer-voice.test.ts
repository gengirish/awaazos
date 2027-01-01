import { describe, expect, it } from "vitest";

import { buyerVoiceLang, foldWord, parseBuyerOrder, soundsLike, type BuyerVoiceItem } from "@/lib/buyer-voice";

const menu = (...names: string[]): BuyerVoiceItem[] => names.map((name) => ({ ref: name, name }));

const KITCHEN = menu(
  "Samosa", "Chai", "Masala Dosa", "Plain Dosa", "Ragi Laddu", "Besan Laddoo", "Paneer Roll", "Paneer Tikka",
  "Chocolate Truffle Cake", "Coke", "Vada Pav", "Bread and Butter", "7 Cup Burfi", "Paneer Do Pyaza", "Gulab Jamun",
);

/** "2 Samosa, 1 Chai"; an unsure line lists its choices with "?". */
function read(said: string, items: BuyerVoiceItem[] = KITCHEN): string {
  return parseBuyerOrder(said, items)
    .lines.map((l) => `${l.qty} ${l.refs.join("?")}`)
    .join(", ");
}

describe("foldWord", () => {
  it.each([
    ["laddoo", "लड्डू"], ["laddu", "लड्डू"], ["paneer", "पनीर"], ["samosa", "समोसा"], ["samosa", "समोसे"],
    ["chai", "चाय"], ["gulab", "गुलाब"], ["jamun", "जामुन"], ["pizza", "पिज़्ज़ा"], ["coffee", "कॉफ़ी"], ["samosas", "samosa"],
  ])("%s is %s", (a, b) => expect(foldWord(a)).toBe(foldWord(b)));

  it.each([
    ["cake", "केक"], ["burger", "बर्गर"], ["biryani", "बिरयानी"], ["sandwich", "सैंडविच"], ["chocolate", "चॉकलेट"],
    ["thepla", "थेपला"], ["cup", "कप"], ["bread", "ब्रेड"], ["dosa", "dhosa"],
  ])("%s sounds like %s", (a, b) => expect(soundsLike(foldWord(a), foldWord(b))).toBeGreaterThanOrEqual(0.76));

  it.each([["cake", "coke"], ["chai", "chaat"], ["dosa", "samosa"], ["puri", "pav"], ["roti", "rice"], ["idli", "imli"]])(
    "%s is not %s",
    (a, b) => expect(soundsLike(foldWord(a), foldWord(b))).toBeLessThan(0.76),
  );
});

describe("parseBuyerOrder", () => {
  it.each([
    ["do samosa aur ek chai", "2 Samosa, 1 Chai"],
    ["दो समोसा और एक चाय", "2 Samosa, 1 Chai"],
    ["2 samosas and 1 chai please", "2 Samosa, 1 Chai"],
    ["I want to order three plates of masala dosa", "3 Masala Dosa"],
    ["mujhe teen plate masala dosa chahiye", "3 Masala Dosa"],
    ["samosa", "1 Samosa"],
    ["samosa chai", "1 Samosa, 1 Chai"],
    ["samosa do chai ek", "2 Samosa, 1 Chai"],
    ["samosa do chai", "1 Samosa, 2 Chai"],
    ["to samosa", "2 Samosa"],
    ["one dozen ragi laddu", "12 Ragi Laddu"],
    ["half dozen ragi laddoo", "6 Ragi Laddu"],
    ["२ गुलाब जामुन", "2 Gulab Jamun"],
    ["do vadapav", "2 Vada Pav"],
    ["truffle cake", "1 Chocolate Truffle Cake"],
    ["2 coke", "2 Coke"],
    ["ek samosa aur do samosa", "3 Samosa"],
  ])("%s → %s", (said, want) => expect(read(said)).toBe(want));

  it("keeps names that carry numbers and joining words", () => {
    expect(read("do bread and butter")).toBe("2 Bread and Butter");
    expect(read("3 burfi")).toBe("3 7 Cup Burfi");
    expect(read("2 7 cup burfi")).toBe("2 7 Cup Burfi");
    expect(read("ek paneer do pyaza")).toBe("1 Paneer Do Pyaza");
    expect(read("2 thali for two", menu("Thali for Two"))).toBe("2 Thali for Two");
  });

  it("gives every choice when a word fits several, and never picks", () => {
    expect(read("do laddu")).toBe("2 Ragi Laddu?Besan Laddoo");
    expect(read("ek dosa aur chai")).toBe("1 Masala Dosa?Plain Dosa, 1 Chai");
    expect(read("chai", menu("Masala Chai", "Chai"))).toBe("1 Chai");
  });

  it("prefers two items over a combo's name, and a longer name over its parts", () => {
    expect(read("samosa aur chai", menu("Samosa", "Chai", "Samosa Chai Combo"))).toBe("1 Samosa, 1 Chai");
    expect(read("bread and butter", menu("Bread", "Butter", "Bread and Butter"))).toBe("1 Bread and Butter");
  });

  it("does not turn a describing word into another item", () => {
    const r = parseBuyerOrder("one cold coffee", menu("Coffee", "Cold Drink"));
    expect(r.lines.map((l) => l.refs)).toEqual([["Coffee"]]);
    expect(r.unknown).toEqual(["cold"]);
  });

  it("leaves out what the buyer doesn't want", () => {
    expect(parseBuyerOrder("do samosa, chai nahi", KITCHEN)).toMatchObject({ lines: [{ qty: 2, refs: ["Samosa"] }], skipped: ["chai"] });
    expect(parseBuyerOrder("दो समोसा चाय नहीं", KITCHEN).skipped).toEqual(["चाय"]);
    expect(parseBuyerOrder("2 samosa no chai", KITCHEN).lines).toHaveLength(1);
    expect(parseBuyerOrder("2 samosa, don't add 2 chai", KITCHEN).lines).toHaveLength(1);
    expect(read("do nahi teen samosa")).toBe("3 Samosa");
  });

  it("says which words it couldn't place", () => {
    expect(parseBuyerOrder("do samosa aur ek jalebi", KITCHEN).unknown).toEqual(["ek jalebi"]);
    expect(read("do jalebi aur samosa")).toBe("1 Samosa");
    expect(read("do hot samosa")).toBe("2 Samosa");
    expect(parseBuyerOrder("chai less sugar", KITCHEN)).toMatchObject({ lines: [{ qty: 1 }], unknown: ["less sugar"] });
    expect(parseBuyerOrder("what time do you open", KITCHEN).lines).toEqual([]);
    expect(parseBuyerOrder("", KITCHEN)).toEqual({ lines: [], skipped: [], unknown: [] });
  });

  const sized: BuyerVoiceItem[] = [
    { ref: "pizza", name: "Veg Pizza", sizes: [{ id: "s", label: "Small" }, { id: "l", label: "Large" }] },
    { ref: "kurta", name: "Cotton Kurta", sizes: [{ id: "r38", label: "Red 38" }, { id: "b38", label: "Blue 38" }, { id: "r", label: "Red" }] },
    { ref: "namkeen", name: "Namkeen", sizes: [{ id: "250", label: "250 g" }, { id: "500", label: "500 g" }] },
    { ref: "shoe", name: "Shoe", sizes: [{ id: "7", label: "7" }, { id: "8", label: "8" }] },
    { ref: "box", name: "Large Gift Box" },
  ];

  it("hears a size or colour, before or after the item", () => {
    const sizes = (said: string) => parseBuyerOrder(said, sized).lines.map((l) => `${l.qty} ${l.refs.join("?")} ${Object.values(l.sizeIds).join()}`);
    expect(sizes("2 large pizza and 1 small pizza")).toEqual(["2 pizza l", "1 pizza s"]);
    expect(sizes("pizza large, kurta red")).toEqual(["1 pizza l", "1 kurta r"]);
    expect(sizes("one blue 38 kurta")).toEqual(["1 kurta b38"]);
    expect(sizes("do 250 gram namkeen")).toEqual(["2 namkeen 250"]);
    expect(sizes("2 shoe size 8")).toEqual(["2 shoe 8"]);
    expect(sizes("7 shoe")).toEqual(["7 shoe "]);
    expect(sizes("pizza")).toEqual(["1 pizza "]);
  });

  it("turns a weight into a quantity only when the item is sold by it", () => {
    const items: BuyerVoiceItem[] = [{ ref: "mango", name: "Mango", unit: "kg" }, { ref: "chikki", name: "Chikki" }];
    expect(parseBuyerOrder("2 kilo mango", items).lines[0]).toMatchObject({ qty: 2, amount: null });
    expect(parseBuyerOrder("mango 3 kg", items).lines[0]).toMatchObject({ qty: 3, amount: null });
    expect(parseBuyerOrder("aadha kilo mango", items).lines[0]).toMatchObject({ qty: 1, amount: "half kg" });
    expect(parseBuyerOrder("250 gram chikki", items).lines[0]).toMatchObject({ qty: 1, amount: "250 g" });
  });

  it("stays quick on a big store and never adds a silly number", () => {
    const big = Array.from({ length: 500 }, (_, i) => ({ ref: `i${i}`, name: `Handmade Cotton Saree Design ${i}` }));
    const started = performance.now();
    parseBuyerOrder("do samosa aur ek chai ".repeat(18), big);
    expect(performance.now() - started).toBeLessThan(800);
    expect(read("9999 samosa")).toBe("99 Samosa");
  });
});

describe("buyerVoiceLang", () => {
  it("keeps the buyer's choice, then follows the phone", () => {
    expect(buyerVoiceLang("hi-IN", "en-US")).toBe("hi-IN");
    expect(buyerVoiceLang(null, "hi")).toBe("hi-IN");
    expect(buyerVoiceLang("kn-IN", "kn-IN")).toBe("en-IN");
    expect(buyerVoiceLang(null, undefined)).toBe("en-IN");
  });
});

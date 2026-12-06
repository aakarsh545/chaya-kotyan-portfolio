// Copy for the photo book and the closing calling card.
// Restored verbatim from the "final copy" commit (c1e6f95) so that content.ts,
// which the rest of the site reads from, stays untouched.
export const bookCopy = {
  cover: {
    scrollCue: "Turn the page",
  },

  // ───────────── PORTRAITS ─────────────
  portraits: {
    label: "THE PHOTO ESSAY",
    title: "PORTRAITS",
    subtitle: "Twelve frames. Not one retake.",
    bookCover: {
      topLeft: "PORTRAITS",
      topRight: "VOL. 01",
      title: "THE CHAYA ISSUE",
      bottomLeft: "GOLDEN HOUR 2026",
      bottomRight: "SPECIAL EDITION",
    },
    lookCloser: "Look closer",
    lightboxClose: "Close",

    // photo-01 cream kurta + rose dupatta | photo-02 motion-blurred
    // photo-03 aqua, hand at hair         | photo-04 aqua, hero
    // photo-05..11 blue saree, garden     | photo-12 vintage filter
    captions: {
      "01": { title: "Eyes Down, Still Winning", sub: "A technique." },
      "02": { title: "In Motion", sub: "Too fast for the shutter." },
      "03": { title: "Hair Check", sub: "Result: magnetic." },
      "04": { title: "The Official Portrait", sub: "Approved. Luminous." },
      "05": { title: "Garden Season", sub: "The flowers were only the background." },
      "06": { title: "Self-Framed", sub: "Unnecessary, but appreciated." },
      "07": { title: "Looking Up", sub: "Unreal light. Unbothered." },
      "08": { title: "The Drape", sub: "Six yards. Zero struggle." },
      "09": { title: "Posture Check", sub: "Also passed. Effortless." },
      "10": { title: "Pleat Inspection", sub: "Strict standards." },
      "11": { title: "On Schedule", sub: "Golden hour arrived for her." },
      "12": { title: "Final Frame", sub: "Filtered. Barely needed it." },
    },
  },

  // ───────────── CLOSING ─────────────
  closing: {
    label: "THE LAST PAGE",
    title: "THE CALLING CARD",

    front: {
      topLeft: "EST. 2026",
      topRight: "VOL. I",
      name: "CHAYA KOTYAN",
      tagline: "Finally finished it. Can you please send me notes now?",
      footer: "Eight disciplines · Zero apologies",
      flip: "Tap to flip",
    },

    back: {
      signature: "Curated by Akarsh",
      note: "Zero refunds.",
      ratePrompt: "Rate this portfolio",
      // shown after she taps a star count
      starReactions: {
        1: "Bold of you.",
        2: "Noted. Resented.",
        3: "Fair. Barely.",
        4: "Almost correct.",
        5: "Correct.",
      },
      sendButton: "Send my review",
      // wa.me link. Replace with Akarsh's number, country code first, digits only.
      whatsappNumber: "91XXXXXXXXXX",
      // {stars} is replaced with the number she picked
      whatsappMessage: "Review of The Chaya Issue: {stars}/5. Comments: ",
    },

    backToTop: "Back to the top",
    footerLine1: "THE CHAYA ISSUE · VOL. I · NOT FOR RESALE",
    footerLine2: "Not for sharing either.",
  },
} as const;

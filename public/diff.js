function escapeHtml(value) {
  return value.replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

function normWordForDiff(value) {
  return value.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function computeWordDiff(textA, textB, textAi) {
  const tokenize = (t) => (t || "").match(/(\s+|[^\s]+)/g) || [];
  const tokensA = tokenize(textA);
  const tokensB = tokenize(textB);
  const tokensAi = tokenize(textAi || "");

  function extractWords(tokens) {
    const words = [];
    const wordIdx = [];
    tokens.forEach((tok, idx) => {
      if (!/^\s+$/.test(tok)) {
        words.push(tok);
        wordIdx.push(idx);
      }
    });
    return { words, wordIdx };
  }

  const { words: wordsA, wordIdx: wordIdxA } = extractWords(tokensA);
  const { words: wordsB, wordIdx: wordIdxB } = extractWords(tokensB);
  const { words: wordsAi, wordIdx: wordIdxAi } = extractWords(tokensAi);

  const N = wordsA.length;
  const M = wordsB.length;

  function runMatching(w1, w2) {
    const match1 = new Set();
    const match2 = new Set();
    const pair1to2 = new Map();

    function findMatches(start1, end1, start2, end2) {
      if (start1 >= end1 || start2 >= end2) return;

      while (start1 < end1 && start2 < end2 && w1[start1] === w2[start2]) {
        match1.add(start1);
        match2.add(start2);
        pair1to2.set(start1, start2);
        start1++;
        start2++;
      }

      while (end1 > start1 && end2 > start2 && w1[end1 - 1] === w2[end2 - 1]) {
        match1.add(end1 - 1);
        match2.add(end2 - 1);
        pair1to2.set(end1 - 1, end2 - 1);
        end1--;
        end2--;
      }

      if (start1 >= end1 || start2 >= end2) return;

      let best1 = -1, best2 = -1, bestScore = 0;
      const limit1 = Math.min(start1 + 120, end1);
      const limit2 = Math.min(start2 + 120, end2);

      for (let i = start1; i < limit1; i++) {
        const wi = w1[i];
        for (let j = start2; j < limit2; j++) {
          if (wi === w2[j]) {
            let score = 1;
            while (i + score < end1 && j + score < end2 && w1[i + score] === w2[j + score]) {
              score++;
            }
            if (score > bestScore) {
              bestScore = score;
              best1 = i;
              best2 = j;
            }
          }
        }
      }

      if (bestScore > 0) {
        for (let k = 0; k < bestScore; k++) {
          match1.add(best1 + k);
          match2.add(best2 + k);
          pair1to2.set(best1 + k, best2 + k);
        }
        findMatches(start1, best1, start2, best2);
        findMatches(best1 + bestScore, end1, best2 + bestScore, end2);
      }
    }

    findMatches(0, w1.length, 0, w2.length);
    return { match1, match2, pair1to2 };
  }

  // 1. Match original (A) with current (B)
  const diffAB = runMatching(wordsA, wordsB);
  // 2. Match AI (Ai) with current (B)
  const diffAiB = wordsAi.length > 0 ? runMatching(wordsAi, wordsB) : null;

  // Map token indexes in tokensA and tokensB to common pairId
  const tokenPairMapA = new Map();
  const tokenPairMapB = new Map();

  diffAB.pair1to2.forEach((bIdx, aIdx) => {
    const pairId = `p_${aIdx}_${bIdx}`;
    tokenPairMapA.set(wordIdxA[aIdx], pairId);
    tokenPairMapB.set(wordIdxB[bIdx], pairId);
  });

  const isRemovedA = new Set();
  for (let a = 0; a < N; a++) {
    if (!diffAB.match1.has(a)) isRemovedA.add(wordIdxA[a]);
  }

  // Classify additions in B: AI added (Green) vs User added (Blue)
  const isAiAddedB = new Set();
  const isUserAddedB = new Set();

  for (let b = 0; b < M; b++) {
    const tokenIdx = wordIdxB[b];
    const fromAi = diffAiB && diffAiB.match2.has(b);
    const fromOrig = diffAB.match2.has(b);

    if (!fromAi) {
      // Not in AI text -> The human/user added or restored this word!
      if (!textAi || textB === textAi) {
        if (!fromOrig) isAiAddedB.add(tokenIdx);
      } else {
        isUserAddedB.add(tokenIdx);
      }
    } else if (!fromOrig) {
      // In AI text, but was not in original text -> AI added it!
      isAiAddedB.add(tokenIdx);
    }
    // Else: present in both AI text and Original text -> UNCHANGED
  }


  function renderTokensToHtml(tokens, isRemovedSet, isAiAddedSet, isUserAddedSet, tokenPairMap, prefix) {
    let outHtml = "";
    let curLineHtml = "";
    let lineIdx = 0;

    function flushLine() {
      outHtml += `<div class="diff-line" data-line-id="${prefix}_${lineIdx}">${curLineHtml || "&nbsp;"}</div>`;
      curLineHtml = "";
      lineIdx++;
    }

    tokens.forEach((tok, idx) => {
      const isWhitespace = /^\s+$/.test(tok);
      if (isWhitespace && tok.includes("\n")) {
        const parts = tok.split("\n");
        for (let p = 0; p < parts.length; p++) {
          if (parts[p]) curLineHtml += escapeHtml(parts[p]);
          if (p < parts.length - 1) {
            flushLine();
          }
        }
        return;
      }

      if (isWhitespace) {
        curLineHtml += escapeHtml(tok);
        return;
      }

      const norm = normWordForDiff(tok);
      const pairId = tokenPairMap.get(idx) || "";
      const pairAttr = pairId ? ` data-pair-id="${pairId}"` : "";
      const normAttr = norm ? ` data-norm="${escapeHtml(norm)}"` : "";

      if (isRemovedSet && isRemovedSet.has(idx)) {
        curLineHtml += `<mark class="diff-del diff-w"${pairAttr}${normAttr} title="Өшірілген сөз">${escapeHtml(tok)}</mark>`;
      } else if (isUserAddedSet && isUserAddedSet.has(idx)) {
        curLineHtml += `<mark class="diff-ins-user diff-w"${pairAttr}${normAttr} title="✏️ Адам қосқан / қайтарған сөз">${escapeHtml(tok)}</mark>`;
      } else if (isAiAddedSet && isAiAddedSet.has(idx)) {
        curLineHtml += `<mark class="diff-ins diff-ins-ai diff-w"${pairAttr}${normAttr} title="✨ TuzetAI қосқан сөз">${escapeHtml(tok)}</mark>`;
      } else {
        curLineHtml += `<span class="diff-w"${pairAttr}${normAttr}>${escapeHtml(tok)}</span>`;
      }
    });

    if (curLineHtml.length > 0 || lineIdx === 0) {
      flushLine();
    }
    return outHtml;
  }

  const htmlA = renderTokensToHtml(tokensA, isRemovedA, null, null, tokenPairMapA, "la");
  const htmlB = renderTokensToHtml(tokensB, null, isAiAddedB, isUserAddedB, tokenPairMapB, "lb");

  return {
    htmlA,
    htmlB,
    removedCount: wordsA.length - diffAB.match1.size,
    addedCount: isAiAddedB.size + isUserAddedB.size,
    aiAddedCount: isAiAddedB.size,
    userAddedCount: isUserAddedB.size,
    origCount: wordsA.length,
    cleanCount: wordsB.length
  };
}

export { computeWordDiff };

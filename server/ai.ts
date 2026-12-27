import type { FormattedBall, InningsSummary, MatchStats } from './types';

const ABUSE_PATTERNS: RegExp[] = [
  /\b(fuck|shit|bitch|asshole|bastard|dick|cunt|whore|slut|retard|faggot|nigger|chutiya|madarchod|behenchod|bhosdike|randi|harami|kamina)\b/i,
  /\b(kill yourself|kys|die|murder you|rape)\b/i,
];

export type AIProviderName = 'gemini' | 'groq' | 'openrouter' | 'openai' | 'fallback';

export function getActiveAIProvider(): AIProviderName {
  if (process.env.GEMINI_API_KEY) return 'gemini';
  if (process.env.GROQ_API_KEY) return 'groq';
  if (process.env.OPENROUTER_API_KEY) return 'openrouter';
  if (process.env.OPENAI_API_KEY) return 'openai';
  return 'fallback';
}

async function callLLM(
  systemPrompt: string,
  userPrompt: string,
  maxTokens = 160,
  temperature = 0.2
): Promise<string | null> {
  const geminiKey = process.env.GEMINI_API_KEY;
  const groqKey = process.env.GROQ_API_KEY;
  const openrouterKey = process.env.OPENROUTER_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;

  if (!geminiKey && !groqKey && !openrouterKey && !openaiKey) {
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    if (geminiKey) {
      const geminiModel = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          generationConfig: { temperature, maxOutputTokens: maxTokens },
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) return text;
      }
    }

    const openaiLike = groqKey
      ? {
          url: 'https://api.groq.com/openai/v1/chat/completions',
          key: groqKey,
          model: 'llama-3.1-8b-instant',
        }
      : openrouterKey
        ? {
            url: 'https://openrouter.ai/api/v1/chat/completions',
            key: openrouterKey,
            model: 'google/gemini-2.0-flash-001',
          }
        : openaiKey
          ? {
              url: 'https://api.openai.com/v1/chat/completions',
              key: openaiKey,
              model: 'gpt-4o-mini',
            }
          : null;

    if (openaiLike) {
      const res = await fetch(openaiLike.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiLike.key}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: openaiLike.model,
          temperature,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const text = data?.choices?.[0]?.message?.content?.trim();
        if (text) return text;
      }
    }
  } catch {
    // Fall back to deterministic grounded implementation
  } finally {
    clearTimeout(timer);
  }
  return null;
}

export function deterministicCommentary(ball: FormattedBall): string {
  const prefix = `${ball.overDisplay} ${ball.bowler} to ${ball.batsman}`;
  if (ball.isWicket) {
    return `${prefix}: OUT! ${ball.dismissedPlayer || ball.batsman} is ${ball.wicketType || 'dismissed'} — score moves to ${ball.totalRuns}/${ball.totalWickets}.`;
  }
  if (ball.extraType === 'wide') {
    return `${prefix}: Wide ball called, ${ball.extraRuns} extra run added (${ball.totalRuns}/${ball.totalWickets}).`;
  }
  if (ball.extraType === 'noball') {
    return `${prefix}: No-ball! ${ball.runs} run${ball.runs === 1 ? '' : 's'} added to the total (${ball.totalRuns}/${ball.totalWickets}).`;
  }
  if (ball.batRuns === 6) {
    return `${prefix}: SIX! ${ball.batsman} launches it into the stands for 6 runs (${ball.totalRuns}/${ball.totalWickets}).`;
  }
  if (ball.batRuns === 4) {
    return `${prefix}: FOUR! Crisp boundary by ${ball.batsman} for 4 runs (${ball.totalRuns}/${ball.totalWickets}).`;
  }
  if (ball.runs === 0) {
    return `${prefix}: Dot ball, tight delivery from ${ball.bowler} (${ball.totalRuns}/${ball.totalWickets}).`;
  }
  return `${prefix}: ${ball.runs} run${ball.runs === 1 ? '' : 's'} taken, moving the score to ${ball.totalRuns}/${ball.totalWickets}.`;
}

export async function generateBallCommentary(ball: FormattedBall): Promise<string> {
  const ballFact = {
    over: ball.overDisplay,
    batsman: ball.batsman,
    bowler: ball.bowler,
    runs: ball.runs,
    batRuns: ball.batRuns,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    score: `${ball.totalRuns}/${ball.totalWickets}`,
  };

  const llm = await callLLM(
    'You are a live cricket commentator. Write ONE concise, exciting line of commentary using ONLY the provided ball JSON. Do not invent any player stats, weather, or extra details.',
    JSON.stringify(ballFact),
    80,
    0.25
  );

  return llm || deterministicCommentary(ball);
}

function deterministicAnswer(stats: MatchStats | null, question: string): string {
  if (!stats || stats.totalBallsRecorded === 0) {
    return 'No balls have been bowled in this match cycle yet, so there are no recorded stats to answer that.';
  }

  const q = question.toLowerCase();

  const matchedBatter = stats.topScorers.find(
    (b) => q.includes(b.name.toLowerCase()) || q.includes(b.name.split(' ').pop()!.toLowerCase())
  );
  const matchedBowler = stats.topBowlers.find(
    (b) => q.includes(b.name.toLowerCase()) || q.includes(b.name.split(' ').pop()!.toLowerCase())
  );

  if (
    matchedBatter &&
    (q.includes('run') || q.includes('score') || q.includes('bat') || q.includes('strike') || !matchedBowler)
  ) {
    return `${matchedBatter.name} has scored ${matchedBatter.runs} runs off ${matchedBatter.balls} balls (${matchedBatter.fours} fours, ${matchedBatter.sixes} sixes, SR ${matchedBatter.strikeRate})${matchedBatter.out ? ' [out]' : ' [not out]'}.`;
  }

  if (matchedBowler && (q.includes('wicket') || q.includes('bowl') || q.includes('econ'))) {
    return `${matchedBowler.name} has taken ${matchedBowler.wickets} wicket${matchedBowler.wickets === 1 ? '' : 's'} for ${matchedBowler.runsConceded} runs in ${matchedBowler.overs} overs (economy ${matchedBowler.economy}).`;
  }

  if (q.includes('top scorer') || q.includes('highest run') || q.includes('most run') || q.includes('leading run')) {
    const top = stats.topScorers[0];
    if (!top) return 'No batting data is recorded yet.';
    return `The top scorer is ${top.name} with ${top.runs} runs off ${top.balls} balls (${top.fours} fours, ${top.sixes} sixes, strike rate ${top.strikeRate}).`;
  }

  if (q.includes('top bowler') || q.includes('most wicket') || q.includes('leading wicket') || q.includes('best bowler')) {
    const top = stats.topBowlers[0];
    if (!top) return 'No bowling data is recorded yet.';
    return `The leading wicket-taker is ${top.name} with ${top.wickets} wicket${top.wickets === 1 ? '' : 's'} for ${top.runsConceded} runs in ${top.overs} overs (economy ${top.economy}).`;
  }

  if (q.includes('score') || q.includes('overs') || q.includes('run rate') || q.includes('target') || q.includes('status')) {
    const targetNote = stats.target ? ` Target is ${stats.target}.` : '';
    return `${stats.battingTeam} is ${stats.score} in ${stats.overs} overs (run rate ${stats.runRate}) in innings ${stats.currentInnings}.${targetNote}`;
  }

  if (q.includes('six') || q.includes('four') || q.includes('boundar')) {
    return `There have been ${stats.totalFours} fours and ${stats.totalSixes} sixes recorded so far in this cycle.`;
  }

  if (q.includes('extra') || q.includes('wide') || q.includes('no ball') || q.includes('noball')) {
    return `Total extras: ${stats.extras.total} (wides: ${stats.extras.wide}, no-balls: ${stats.extras.noball}, byes: ${stats.extras.bye}, leg-byes: ${stats.extras.legbye}).`;
  }

  return 'I cannot answer that from the available match data. Try asking about the current score, run rate, top scorer, leading wicket-taker, boundaries, or extras.';
}

export async function answerMatchQuestion(stats: MatchStats | null, question: string): Promise<string> {
  if (!question || typeof question !== 'string' || !question.trim()) {
    return 'Please ask a question about the match.';
  }
  if (!stats || stats.totalBallsRecorded === 0) {
    return 'No balls have been bowled in this match cycle yet, so there are no recorded stats to answer that.';
  }

  const systemPrompt = [
    'You are "Ask the Match", a strictly grounded cricket stats assistant.',
    'Answer ONLY using the exact numbers and facts in MATCH_DATA below.',
    'NEVER invent, guess, or extrapolate any number or fact.',
    'If the question asks about anything not present in MATCH_DATA (e.g., career stats, weather, pitch report, player age, predictions/future winner, ticket price, or external cricket facts), reply exactly: "I cannot answer that from the available match data."',
    'Keep answers concise (1-2 sentences).',
  ].join(' ');

  const userPrompt = `MATCH_DATA:\n${JSON.stringify(stats)}\n\nQUESTION: ${question.trim()}`;
  const llm = await callLLM(systemPrompt, userPrompt, 150, 0);

  return llm || deterministicAnswer(stats, question);
}

export async function moderateChatMessage(
  text: string
): Promise<{ allowed: boolean; reason?: string }> {
  if (!text || typeof text !== 'string' || !text.trim()) {
    return { allowed: false, reason: 'Message cannot be empty' };
  }

  const clean = text.trim();
  for (const pattern of ABUSE_PATTERNS) {
    if (pattern.test(clean)) {
      return {
        allowed: false,
        reason: 'Message blocked by AI moderation: abusive or hateful language is not allowed.',
      };
    }
  }

  const llm = await callLLM(
    'You are a strict chat moderator for a family-friendly cricket match chat. Reply ONLY "ALLOW" or "BLOCK" (if the message contains abuse, hate speech, harassment, slurs, or threats).',
    clean,
    10,
    0
  );

  if (llm && llm.toUpperCase().includes('BLOCK')) {
    return { allowed: false, reason: 'Message blocked by AI moderation.' };
  }

  return { allowed: true };
}

export async function generateInningsSummary(
  stats: MatchStats,
  innings: number
): Promise<InningsSummary> {
  const topBat = stats.topScorers[0];
  const topBowl = stats.topBowlers[0];

  const fallback: InningsSummary = {
    innings,
    headline: `Innings ${innings} Complete: ${stats.battingTeam} finished at ${stats.score} (${stats.overs} ov, RR ${stats.runRate})`,
    highlights: [
      topBat
        ? `Top batting effort: ${topBat.name} scored ${topBat.runs} (${topBat.balls}b, ${topBat.fours}x4, ${topBat.sixes}x6).`
        : `${stats.battingTeam} posted ${stats.score} in ${stats.overs} overs.`,
      topBowl
        ? `Pick of the bowlers: ${topBowl.name} returned ${topBowl.wickets}/${topBowl.runsConceded} in ${topBowl.overs} overs.`
        : `Bowling unit conceded ${stats.extras.total} extras.`,
      `Boundary count: ${stats.totalFours} fours and ${stats.totalSixes} sixes with ${stats.extras.total} extras.`,
    ],
  };

  const llm = await callLLM(
    'Summarize this cricket innings in JSON with keys "headline" (string) and "highlights" (array of exactly 3 short bullet strings) using ONLY the provided stats. Return valid JSON only.',
    JSON.stringify({ innings, ...stats }),
    220
  );

  if (llm) {
    try {
      const cleaned = llm.replace(/```json|```/g, '').trim();
      const parsed = JSON.parse(cleaned) as { headline?: string; highlights?: string[] };
      if (parsed.headline && Array.isArray(parsed.highlights) && parsed.highlights.length === 3) {
        return { innings, headline: parsed.headline, highlights: parsed.highlights };
      }
    } catch {
      // use fallback
    }
  }

  return fallback;
}

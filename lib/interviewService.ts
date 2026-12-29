import { GoogleGenAI, Type } from '@google/genai';

export const CRITERION_ORDER = [
  'Relevance',
  'Clarity & Structure',
  'Reasoning',
  'Use of Specific Examples',
] as const;

export type CriterionKey = (typeof CRITERION_ORDER)[number];

export interface RubricInput {
  key: CriterionKey;
  summary: string;
  level1: string;
  level3: string;
  level5: string;
}

export interface EvaluateBody {
  roleTitle: string;
  question: {
    category: string;
    prompt: string;
  };
  rubric: RubricInput[];
  answer: string;
  previousAnswer?: string;
  previousScores?: Array<{ criterion: string; score: number }>;
}

export interface ApiResult {
  status: number;
  body: Record<string, unknown>;
}

const DEFAULT_MODELS = [
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash',
] as const;

const customRoleCache = new Map<string, Record<string, unknown>>();

function getModelCandidates(): string[] {
  const configured = process.env.GEMINI_MODEL?.trim();
  const models = configured ? [configured, ...DEFAULT_MODELS] : [...DEFAULT_MODELS];
  return Array.from(new Set(models));
}

function resolveApiKey(apiKeyOverride?: string): string {
  return (apiKeyOverride?.trim() || process.env.GEMINI_API_KEY?.trim() || '');
}

function getGenAIClient(apiKeyOverride?: string): GoogleGenAI {
  const apiKey = resolveApiKey(apiKeyOverride);
  if (!apiKey) {
    throw new Error('MISSING_API_KEY');
  }
  return new GoogleGenAI({ apiKey });
}

function clampScore(n: number): number {
  return Math.min(5, Math.max(1, Math.round(n)));
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function countPatternMatches(text: string, patterns: RegExp[]): number {
  return patterns.reduce((total, re) => total + (re.test(text) ? 1 : 0), 0);
}

function extractFirstMatchingClause(answer: string, patterns: RegExp[]): string | null {
  for (const re of patterns) {
    const match = answer.match(re);
    if (match && match[0]) {
      const idx = answer.indexOf(match[0]);
      if (idx !== -1) {
        const start = Math.max(0, answer.lastIndexOf(' ', Math.max(0, idx - 18)) + 1);
        const endSpace = answer.indexOf(' ', idx + match[0].length + 28);
        const rawSlice = answer
          .slice(start, endSpace === -1 ? Math.min(answer.length, idx + match[0].length + 32) : endSpace)
          .replace(/^[,.;:\s]+|[,.;:\s]+$/g, '');
        const exact = recoverExactSubstring(answer, rawSlice);
        if (exact && exact.length >= 6) return exact;
      }
    }
  }
  return null;
}

const STOP_WORDS = new Set([
  'about', 'after', 'again', 'always', 'answer', 'because', 'before', 'being', 'between',
  'could', 'describe', 'during', 'explain', 'first', 'found', 'great', 'would', 'should',
  'their', 'there', 'these', 'thing', 'things', 'think', 'those', 'through', 'times',
  'using', 'where', 'which', 'while', 'worked', 'working', 'yours', 'yourself', 'tell',
  'time', 'when', 'what', 'with', 'your', 'from', 'that', 'this', 'have', 'were', 'they',
]);

function extractKeywords(prompt: string): string[] {
  return Array.from(
    new Set(
      prompt
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !STOP_WORDS.has(w))
    )
  );
}

function evaluateAnswerLocally(params: {
  roleTitle: string;
  questionPrompt: string;
  questionCategory: string;
  answer: string;
  previousAnswer?: string;
  previousScores?: Array<{ criterion: string; score: number }>;
}): ApiResult {
  const { roleTitle, questionPrompt, questionCategory, answer, previousAnswer, previousScores } = params;
  const lower = answer.toLowerCase();
  const words = answer.split(/\s+/).filter(Boolean);
  const wordCount = words.length;
  const sentences = splitSentences(answer);
  const sentenceCount = sentences.length;

  const isVeryShort = wordCount < 15;

  // Relevance signals: keyword overlap with prompt + synonyms + direct ownership phrasing
  const promptKeywords = extractKeywords(questionPrompt);
  const expandAliases = (kw: string): string[] => {
    if (kw === 'pull') return ['pull', 'pr'];
    if (kw === 'request') return ['request', 'pr'];
    if (kw === 'feedback') return ['feedback', 'review', 'flagged', 'comment'];
    if (kw === 'database') return ['database', 'db', 'sql', 'query'];
    if (kw === 'performance') return ['performance', 'perf', 'latency', 'speed'];
    return [kw];
  };
  const matchedKeywords = promptKeywords.filter((kw) =>
    expandAliases(kw).some((alias) => new RegExp(`\\b${alias}\\b`, 'i').test(lower))
  );
  const keywordRatio = promptKeywords.length > 0 ? matchedKeywords.length / promptKeywords.length : 0.5;
  const hasOwnership = /\b(i|i'd|i've|my|me)\b/i.test(answer);

  let relevanceScore = 2;
  if (!isVeryShort) {
    if (keywordRatio >= 0.3 || matchedKeywords.length >= 2) relevanceScore += 1;
    if (wordCount >= 45 && hasOwnership && (keywordRatio >= 0.4 || matchedKeywords.length >= 2)) relevanceScore += 1;
    if (wordCount >= 65 && (keywordRatio >= 0.5 || matchedKeywords.length >= 3)) relevanceScore += 1;
  } else {
    relevanceScore = wordCount < 6 ? 1 : 2;
  }
  relevanceScore = clampScore(relevanceScore);

  // Clarity & Structure signals
  const structureSignals = countPatternMatches(lower, [
    /\b(situation|context|background)\b/,
    /\b(task|goal|objective|constraint|problem)\b/,
    /\b(action|approach|first|then|next|after|finally|specifically)\b/,
    /\b(result|outcome|impact|verified|verification|takeaway)\b/,
    /\b(option|alternative|trade-off|tradeoff|however|therefore)\b/,
  ]);
  const hasLineBreaks = answer.includes('\n');
  let clarityScore = 1;
  if (!isVeryShort) {
    clarityScore = 2;
    if (sentenceCount >= 3) clarityScore += 1;
    if (structureSignals >= 2 || hasLineBreaks) clarityScore += 1;
    if (structureSignals >= 3 && wordCount >= 55 && wordCount <= 220) clarityScore += 1;
  }
  clarityScore = clampScore(clarityScore);

  // Reasoning signals
  const reasoningSignals = countPatternMatches(lower, [
    /\b(instead of|rather than|alternative|considered|compared|versus|vs\.?)\b/,
    /\b(trade-off|tradeoff|risk|edge case|constraint|bottleneck|cost|latency|scale|maintainab|regress)\b/,
    /\b(verified|validated|tested|reproduced|isolated|measured|monitored|verify)\b/,
    /\b(so that|in order to|due to|which meant)\b/,
    /\b(prioritized|scoped|decomposed|split|decided to)\b/,
  ]);
  let reasoningScore = 1;
  if (!isVeryShort) {
    reasoningScore = 2;
    if (reasoningSignals >= 1) reasoningScore += 1;
    if (reasoningSignals >= 2 && wordCount >= 50) reasoningScore += 1;
    if (reasoningSignals >= 3 && wordCount >= 65) reasoningScore += 1;
  }
  reasoningScore = clampScore(reasoningScore);

  // Specific Examples & Metrics signals
  const hasNumbersOrMetrics = /\b\d+(\.\d+)?(%|x|ms|s|sec|min|hr|hrs|days?|weeks?|kb|mb|gb|\+|k)?\b/i.test(answer);
  const hasTechnicalArtifacts = countPatternMatches(lower, [
    /\b(sql|python|react|node|api|test|tests|jest|pytest|git|query|index|cache|dashboard|schema|log|logs|curl|metric|metrics|a\/b|ci|cd|deploy|endpoint|database|pipeline|cohort|funnel|sprint|roadmap|helper|function|module|unit)\b/,
    /\b(before|after|reduced|improved|increased|cut|eliminated|saved|dropped|grew|shipped|zero|merged)\b/,
    /\b(pull request|pr|code review|null|empty|edge)\b/,
  ]);
  let examplesScore = 1;
  if (!isVeryShort) {
    examplesScore = 2;
    if (hasTechnicalArtifacts >= 1 && !/\b(a few|some|worked fine|messy)\b/i.test(lower)) examplesScore += 1;
    if (hasNumbersOrMetrics) examplesScore += 1;
    if (hasNumbersOrMetrics && hasTechnicalArtifacts >= 2 && wordCount >= 60) examplesScore += 1;
  }
  examplesScore = clampScore(examplesScore);

  const scores = [
    {
      criterion: 'Relevance' as CriterionKey,
      score: relevanceScore,
      justification: isVeryShort
        ? 'The response is too brief to fully answer the prompt; add context, your role, and the final outcome.'
        : relevanceScore >= 4
          ? `Addresses the ${questionCategory.toLowerCase()} prompt directly with clear first-person ownership.`
          : 'Touches on the topic, but tighten the opening sentence so it answers the exact prompt immediately.',
    },
    {
      criterion: 'Clarity & Structure' as CriterionKey,
      score: clarityScore,
      justification:
        clarityScore >= 4
          ? 'Uses clear sequencing and digestible sentences that make the progression easy to follow.'
          : 'Add explicit signposts (Context → Decision/Action → Verification → Result) to make the flow sharper.',
    },
    {
      criterion: 'Reasoning' as CriterionKey,
      score: reasoningScore,
      justification:
        reasoningScore >= 4
          ? 'Explains the rationale behind choices using cause-and-effect or trade-off language.'
          : 'Make your decision-making explicit by explaining why you chose this approach over at least one alternative.',
    },
    {
      criterion: 'Use of Specific Examples' as CriterionKey,
      score: examplesScore,
      justification:
        examplesScore >= 4
          ? 'Includes concrete details, artifacts, or measurable outcomes to back up claims.'
          : 'Replace general wording with exact tools, actions you personally took, and a before/after metric.',
    },
  ];

  // Collect exact verbatim evidence highlights from the user's actual text
  const evidence: Array<{
    id: string;
    quote: string;
    criterion: CriterionKey;
    issue: string;
    suggestion: string;
  }> = [];
  const usedRanges: Array<{ start: number; end: number }> = [];

  const pushEvidence = (
    quote: string | null,
    criterion: CriterionKey,
    issue: string,
    suggestion: string
  ) => {
    if (!quote) return;
    const exact = recoverExactSubstring(answer, quote);
    if (!exact) return;
    const start = answer.indexOf(exact);
    if (start === -1) return;
    const end = start + exact.length;
    const overlaps = usedRanges.some((r) => !(end <= r.start || start >= r.end));
    if (overlaps) return;
    usedRanges.push({ start, end });
    evidence.push({
      id: `ev-${evidence.length + 1}`,
      quote: exact,
      criterion,
      issue,
      suggestion,
    });
  };

  // Look for vague phrasing first
  const vagueQuote = extractFirstMatchingClause(answer, [
    /\b(worked fine|a few [a-z]+|some [a-z]+|messy and hard to read|really hard|a lot of|trying different things|stuff|things|eventually|kind of|sort of|felt bad)\b/i,
  ]);
  if (vagueQuote) {
    pushEvidence(
      vagueQuote,
      'Use of Specific Examples',
      'This phrase relies on vague wording rather than concrete artifacts or measurable detail.',
      'Swap in exact names, numbers, or actions (e.g., which function/module changed, how many cases were tested, or the exact impact).'
    );
  }

  // Highlight reasoning opportunity or strength
  const reasoningQuote = extractFirstMatchingClause(answer, [
    /\b(because|instead of|rather than|trade-off|tradeoff|agreed to|decided to|so we could)\b/i,
  ]);
  if (reasoningQuote) {
    pushEvidence(
      reasoningQuote,
      'Reasoning',
      reasoningScore >= 4
        ? 'Strong reasoning anchor linking your decision to a goal or constraint.'
        : 'Good hint of intent, though the underlying trade-off or alternative considered is not stated.',
      'Add one sentence explaining what alternative you ruled out and why this option fit the constraint best.'
    );
  } else if (sentences.length >= 2) {
    pushEvidence(
      sentences[1].slice(0, 90),
      'Reasoning',
      'Describes what happened, but does not yet explain why this path was chosen.',
      'State the constraint you weighed and how you verified the decision worked.'
    );
  }

  // Highlight opening sentence for Relevance / Clarity
  if (sentences.length >= 1) {
    const opening = sentences[0].length > 95 ? sentences[0].slice(0, 95).replace(/\s+\S*$/, '') : sentences[0];
    pushEvidence(
      opening,
      relevanceScore <= 3 ? 'Relevance' : 'Clarity & Structure',
      relevanceScore <= 3
        ? 'Your opening sets background context before delivering a direct headline answer.'
        : 'Clear setup that can be made even punchier by previewing the outcome or core trade-off.',
      'Lead with a 1-sentence thesis stating the exact problem and your final result, then walk through the steps.'
    );
  }

  // Ensure outcome/final sentence highlight if available
  if (sentences.length >= 3) {
    const closing = sentences[sentences.length - 1];
    const closingSlice = closing.length > 95 ? closing.slice(0, 95).replace(/\s+\S*$/, '') : closing;
    pushEvidence(
      closingSlice,
      examplesScore <= 3 ? 'Use of Specific Examples' : 'Clarity & Structure',
      hasNumbersOrMetrics
        ? 'Good closing takeaway—verify that the metric ties directly back to your action.'
        : 'Closes the story without a quantified result or concrete verification step.',
      'End with a measurable outcome (e.g., latency drop, error rate, review turnaround time, or test count).'
    );
  }

  const weakCriteria = [...scores].sort((a, b) => a.score - b.score);
  const lowest = weakCriteria[0];

  const overall_summary = isVeryShort
    ? `This draft is ${wordCount} word${wordCount === 1 ? '' : 's'}, which is too brief to demonstrate depth for a ${roleTitle} interview. Expand it to 60–140 words using a clear Context → Action → Reasoning → Result structure. (Scored with InterviewMirror's built-in rubric engine — add a Gemini API key for full AI critique.)`
    : `Your ${wordCount}-word response covers the ${questionCategory.toLowerCase()} scenario, scoring strongest on ${weakCriteria[weakCriteria.length - 1].criterion} (${weakCriteria[weakCriteria.length - 1].score}/5) and with the most room to grow on ${lowest.criterion} (${lowest.score}/5). Tightening structure and adding concrete specifics will raise clarity and persuasiveness. (Scored with the built-in rubric engine — add a Gemini API key for deeper AI feedback.)`;

  const top_3_fixes: string[] = [];
  if (!hasNumbersOrMetrics) {
    top_3_fixes.push(
      'Add at least one concrete metric or verification count (e.g., latency reduced by 30%, 3 edge-case tests added, merged 1 day ahead of deadline).'
    );
  }
  if (reasoningScore <= 3) {
    top_3_fixes.push(
      'Include an explicit trade-off: name one alternative approach you considered and explain why you chose your final path.'
    );
  }
  if (structureSignals < 2) {
    top_3_fixes.push(
      'Signpost your answer clearly using Context → Action (what I personally did) → Verification → Measurable Result.'
    );
  }
  if (top_3_fixes.length < 3) {
    top_3_fixes.push(
      'Trim generic background setup and lead with a concise 1-sentence thesis answering the prompt directly.'
    );
  }
  if (top_3_fixes.length < 3) {
    top_3_fixes.push(
      'Replace vague phrases ("worked fine", "a few changes") with exact tools, modules, or stakeholder actions you owned.'
    );
  }
  if (top_3_fixes.length < 3) {
    top_3_fixes.push(
      'Close with one crisp takeaway describing what you verified or what you would repeat next time.'
    );
  }

  const improved_example =
    questionCategory === 'Technical'
      ? `Context: In a recent ${roleTitle} project, I faced the constraint described in this prompt ("${questionPrompt.slice(0, 72)}${questionPrompt.length > 72 ? '...' : ''}").\nDecision & Trade-off: Rather than applying a quick patch that masked root causes, I compared two options and picked the cleaner, maintainable design because it minimized regression risk.\nAction & Verification: I isolated the failing path, implemented the targeted fix, and added automated checks covering normal and edge cases.\nResult: The change shipped cleanly with measurable reliability gains and clearer documentation for the team.`
      : `Situation: During a tight team deadline relevant to ${roleTitle}, a disagreement or blocker put our delivery at risk.\nTask: My goal was to address the feedback objectively without delaying the release.\nAction: I listened first to pinpoint the exact gap, separated my personal effort from the team's maintainability standard, and refactored the highest-impact areas while keeping scope tightly bounded.\nResult: We merged on time with zero follow-up regressions and agreed on a lightweight checklist that reduced review friction on subsequent PRs.`;

  let improvement_note: string | undefined;
  if (previousAnswer && previousAnswer.trim().length > 0) {
    const prevAvg =
      Array.isArray(previousScores) && previousScores.length > 0
        ? previousScores.reduce((s, item) => s + Number(item.score || 0), 0) / previousScores.length
        : 0;
    const newAvg = scores.reduce((s, item) => s + item.score, 0) / scores.length;
    const diff = Number((newAvg - prevAvg).toFixed(1));
    const prevWords = previousAnswer.trim().split(/\s+/).length;
    const wordDiff = wordCount - prevWords;
    if (diff > 0) {
      improvement_note = `Your revised answer improved the average score by +${diff.toFixed(1)} (${wordDiff >= 0 ? `+${wordDiff}` : wordDiff} words) by adding stronger structure, reasoning, or specific detail.`;
    } else if (diff < 0) {
      improvement_note = `Your revised draft scored ${diff.toFixed(1)} vs. the prior attempt. Double-check that you preserved your strongest specifics, metrics, and reasoning.`;
    } else {
      improvement_note = `Scores held steady (${newAvg.toFixed(1)}/5). To break higher, add an explicit trade-off and a quantified before/after result.`;
    }
  }

  return {
    status: 200,
    body: {
      scores,
      evidence,
      overall_summary,
      top_3_fixes: top_3_fixes.slice(0, 3),
      improved_example,
      improvement_note,
      source: 'built-in',
    },
  };
}

function createCustomRoleLocally(customRole: string): ApiResult {
  const roleLabel = customRole.trim();
  return {
    status: 200,
    body: {
      id: `custom-${Date.now()}`,
      title: roleLabel,
      subtitle: `Tailored starter rubric and 5 practice prompts for ${roleLabel} (add a Gemini API key for AI-generated custom sets).`,
      isCustom: true,
      source: 'built-in',
      rubric: [
        {
          key: 'Relevance',
          label: 'Relevance',
          summary: `Directly answers the ${roleLabel} prompt without drifting off-topic.`,
          level1: 'Discusses unrelated work or misses the core requirement of the prompt.',
          level3: 'Addresses the prompt generally, though some backstory pulls focus away.',
          level5: 'Stays tightly focused on the exact scenario, constraint, or decision asked.',
        },
        {
          key: 'Clarity & Structure',
          label: 'Clarity & Structure',
          summary: 'Organizes thoughts with clear signposting and concise pacing.',
          level1: 'Jumps around chronologically with no clear beginning, action, or outcome.',
          level3: 'Understandable sequence, though key takeaways are buried in long sentences.',
          level5: 'Crisp Context → Decision/Action → Verification → Result structure throughout.',
        },
        {
          key: 'Reasoning',
          label: 'Reasoning',
          summary: `Explains the "why" behind ${roleLabel} decisions and trade-offs.`,
          level1: 'States what happened without explaining why a choice was made.',
          level3: 'Mentions rationale briefly, without weighing alternatives or risks.',
          level5: 'Articulates constraints, rejected alternatives, trade-offs, and verification.',
        },
        {
          key: 'Use of Specific Examples',
          label: 'Use of Specific Examples',
          summary: 'Backs up claims with concrete actions, tools, and measurable outcomes.',
          level1: 'Relies on vague generalities ("worked hard", "improved things").',
          level3: 'Includes a real scenario, though personal ownership or metrics are missing.',
          level5: 'Names exact artifacts, personal actions, and before/after impact metrics.',
        },
      ],
      questions: [
        {
          id: 'custom-1',
          category: 'Behavioral',
          prompt: `Tell me about a time you received critical feedback on your work as a ${roleLabel}. How did you respond?`,
          focusHint: 'Show objectivity, specific changes made, and what improved afterward.',
          demoWeakAnswer:
            'During a recent project a teammate said my work was messy and hard to follow. At first I felt frustrated because I spent a lot of time on it. Eventually we talked and I made a few updates so we could finish before the deadline.',
          demoStrongAnswer:
            'Situation: On a tight sprint, a peer flagged that my deliverable lacked clear assumptions. Task: I needed to align with team standards without delaying launch. Action: I asked for the top two confusing sections, restructured them with explicit criteria, and added a brief checklist. Result: We shipped on time and cut review back-and-forth by roughly half on the next two tasks.',
        },
        {
          id: 'custom-2',
          category: 'Technical',
          prompt: `Describe a complex problem or ambiguous requirement you tackled in ${roleLabel}. How did you break it down?`,
          focusHint: 'Walk through constraints, options considered, trade-offs, and verification.',
          demoWeakAnswer:
            'We had a really tricky requirement and everyone was confused at first. I tried a couple of ideas until something finally worked and the team was happy with it.',
          demoStrongAnswer:
            'Context: A stakeholder requested a broad improvement with no success metric. Approach: I broke it into three testable hypotheses, compared a quick short-term fix against a scalable redesign, and chose the incremental option to reduce risk. Verification: I measured baseline performance first, shipped behind a check, and validated a 25% improvement with zero regressions.',
        },
        {
          id: 'custom-3',
          category: 'Behavioral',
          prompt: `Describe a time you had to prioritize competing tasks under a tight deadline in ${roleLabel}.`,
          focusHint: 'Explain your prioritization criteria, communication, and delivered outcome.',
          demoWeakAnswer:
            'I had two important projects due the same week. I worked late hours and tried to do a bit of both until they were done.',
          demoStrongAnswer:
            'Situation: Two high-visibility deliverables converged in the same week. Task: Protect the highest-impact outcome without blindsiding stakeholders. Action: I ranked both by user impact and dependencies, proposed moving a non-critical scope item by 48 hours, and shared a clear milestone update. Result: Both core milestones landed on schedule with full stakeholder alignment.',
        },
        {
          id: 'custom-4',
          category: 'Technical',
          prompt: `How do you evaluate quality and verify that your output is ready to ship as a ${roleLabel}?`,
          focusHint: 'Name concrete checks, edge cases, metrics, and review habits.',
          demoWeakAnswer:
            'I usually look over my work carefully and make sure it looks right before sending it to the team.',
          demoStrongAnswer:
            'I use a three-step verification loop: first, define concrete acceptance criteria tied to the goal; second, check edge cases and failure modes against real data or automated checks; third, run a concise peer review focusing on assumptions and maintainability. This catches defects early and reduces rework after launch.',
        },
        {
          id: 'custom-5',
          category: 'Behavioral',
          prompt: `Tell me about a time you disagreed with a teammate's approach. How did you resolve it?`,
          focusHint: 'Highlight evidence-based discussion, respect, and the agreed outcome.',
          demoWeakAnswer:
            'We disagreed on how to do a task. I explained my idea and we eventually compromised so we could move on.',
          demoStrongAnswer:
            'Situation: A teammate and I favored different approaches before a key review. Action: Instead of debating opinions, I wrote a one-page comparison of cost, risk, and speed for both options and suggested a small pilot to validate our biggest assumption. Result: We converged in 30 minutes on the lower-risk option and hit our milestone without friction.',
        },
      ],
    },
  };
}

function recoverExactSubstring(answer: string, rawQuote: string): string | null {
  const quote = rawQuote.trim();
  if (!quote || quote.length < 3) return null;
  if (answer.includes(quote)) return quote;

  const lowerAnswer = answer.toLowerCase();
  const lowerQuote = quote.toLowerCase();
  const idx = lowerAnswer.indexOf(lowerQuote);
  if (idx !== -1) {
    return answer.slice(idx, idx + quote.length);
  }
  return null;
}

function isRetryableOrFallbackError(err: unknown): boolean {
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;
  if (status === 404 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('404') ||
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('not supported') ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('fetch failed') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateWithRetryAndFallback(
  ai: GoogleGenAI,
  params: {
    contents: string;
    systemInstruction?: string;
    responseSchema: Record<string, unknown>;
  }
) {
  const models = getModelCandidates();
  const delaysMs = [0, 300, 900];

  let lastError: unknown;
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const delay = delaysMs[Math.min(i, delaysMs.length - 1)];
    if (delay > 0) {
      await sleep(delay);
    }
    try {
      return await ai.models.generateContent({
        model,
        contents: params.contents,
        config: {
          ...(params.systemInstruction ? { systemInstruction: params.systemInstruction } : {}),
          seed: 42,
          responseMimeType: 'application/json',
          responseSchema: params.responseSchema,
        },
      });
    } catch (err) {
      lastError = err;
      if (!isRetryableOrFallbackError(err)) {
        throw err;
      }
    }
  }

  throw lastError;
}

export function mapApiError(err: unknown): { status: number; message: string } {
  const msg = err instanceof Error ? err.message : String(err);
  console.error('[InterviewMirror API error]', msg);
  if (msg === 'MISSING_API_KEY') {
    return {
      status: 500,
      message:
        'Gemini API key is not configured. Add GEMINI_API_KEY to your environment variables (e.g., .env locally or Vercel Project Settings).',
    };
  }
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      message: 'Rate limit or free-tier quota reached. Wait a few seconds and click Retry.',
    };
  }
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
    return {
      status: 403,
      message: 'Gemini API access was denied. Please verify your GEMINI_API_KEY.',
    };
  }
  return {
    status: 500,
    message: 'Unable to complete the evaluation right now. Please try again.',
  };
}

export async function evaluateAnswer(rawBody: unknown, apiKeyOverride?: string): Promise<ApiResult> {
  try {
    const body = (rawBody ?? {}) as Partial<EvaluateBody>;
    const roleTitle = typeof body.roleTitle === 'string' ? body.roleTitle.trim() : '';
    const answer = typeof body.answer === 'string' ? body.answer.trim() : '';
    const questionPrompt = typeof body.question?.prompt === 'string' ? body.question.prompt.trim() : '';
    const questionCategory =
      typeof body.question?.category === 'string' ? body.question.category.trim() : 'General';
    const rubric = Array.isArray(body.rubric) ? body.rubric : [];

    if (!roleTitle || !questionPrompt || rubric.length !== 4) {
      return {
        status: 400,
        body: { error: 'Invalid evaluation payload: role, question, and 4 rubric criteria are required.' },
      };
    }

    if (!answer) {
      return {
        status: 400,
        body: { error: 'Please write an answer before submitting for evaluation.' },
      };
    }

    if (answer.length > 8000) {
      return {
        status: 400,
        body: { error: 'Answer is too long (maximum 8,000 characters). Please tighten your response.' },
      };
    }

    const isRevision = typeof body.previousAnswer === 'string' && body.previousAnswer.trim().length > 0;
    const rubricText = rubric
      .map(
        (r) =>
          `- ${r.key} (${r.summary})\n  1: ${r.level1}\n  3: ${r.level3}\n  5: ${r.level5}`
      )
      .join('\n');

    const revisionContext = isRevision
      ? `\n\nPRIOR ATTEMPT FOR COMPARISON:\nPrevious Answer:\n"""\n${body.previousAnswer}\n"""\nPrevious Scores: ${JSON.stringify(
          body.previousScores ?? []
        )}\nAlso provide "improvement_note" (1-2 factual sentences explaining what specifically improved or changed between the previous answer and this revised answer).`
      : '';

    const systemInstruction = `You are InterviewMirror, a calm, objective interview coach evaluating ONLY the written text of a candidate's practice answer.

STRICT EVALUATION RULES:
1. Evaluate ONLY against these exact 4 rubric criteria: "Relevance", "Clarity & Structure", "Reasoning", "Use of Specific Examples". Never invent or reference any other criterion.
2. Score each criterion strictly as an integer 1, 2, 3, 4, or 5 anchored to the visible rubric descriptions.
3. Every entry in "evidence" MUST set "quote" to an EXACT verbatim substring copied character-for-character from the candidate's answer (same casing and punctuation, no ellipses, no paraphrasing).
4. If the answer is very short (e.g. under 15 words), gibberish, or off-topic, say so plainly in "overall_summary" and the criterion justifications rather than inventing evidence or stretching quotes. Only return quotes that actually exist in the answer (or an empty array if none apply).
5. Evaluate ONLY the text provided. Never infer personality, honesty, confidence, appearance, accent, name, or job suitability. Never guarantee employment outcomes.
6. Provide exactly 3 concrete, actionable steps in "top_3_fixes" and an "improved_example" answer demonstrating how to apply those fixes for this role and question.`;

    const prompt = `Target Role: ${roleTitle}
Question Type: ${questionCategory}
Interview Question: ${questionPrompt}

Visible Rubric (1-5 scale):
${rubricText}

Candidate's Answer:
"""
${answer}
"""${revisionContext}`;

    if (!resolveApiKey(apiKeyOverride)) {
      return evaluateAnswerLocally({
        roleTitle,
        questionPrompt,
        questionCategory,
        answer,
        previousAnswer: typeof body.previousAnswer === 'string' ? body.previousAnswer : undefined,
        previousScores: Array.isArray(body.previousScores) ? body.previousScores : undefined,
      });
    }

    const ai = getGenAIClient(apiKeyOverride);
    const response = await generateWithRetryAndFallback(ai, {
      contents: prompt,
      systemInstruction,
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          scores: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                criterion: {
                  type: Type.STRING,
                  description: 'Must be exactly one of: Relevance, Clarity & Structure, Reasoning, Use of Specific Examples',
                },
                score: {
                  type: Type.INTEGER,
                  description: 'Integer score from 1 to 5.',
                },
                justification: {
                  type: Type.STRING,
                  description: 'Exactly one concise sentence justifying the score based on the answer text.',
                },
              },
              required: ['criterion', 'score', 'justification'],
            },
          },
          evidence: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                quote: {
                  type: Type.STRING,
                  description: 'Exact verbatim substring copied directly from the candidate answer.',
                },
                criterion: {
                  type: Type.STRING,
                  description: 'Must be one of: Relevance, Clarity & Structure, Reasoning, Use of Specific Examples',
                },
                issue: {
                  type: Type.STRING,
                  description: 'What is weak or notable about this specific phrase.',
                },
                suggestion: {
                  type: Type.STRING,
                  description: 'Concrete way to improve or strengthen this specific phrase.',
                },
              },
              required: ['quote', 'criterion', 'issue', 'suggestion'],
            },
          },
          overall_summary: {
            type: Type.STRING,
            description: '2-3 objective sentences summarizing answer strengths and main gap.',
          },
          top_3_fixes: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Exactly 3 concrete, actionable steps the candidate should take next.',
          },
          improved_example: {
            type: Type.STRING,
            description: 'A strong example answer showing how to apply the top 3 fixes.',
          },
          improvement_note: {
            type: Type.STRING,
            description: 'When comparing a revised answer to a previous attempt, 1-2 sentences describing what improved.',
          },
        },
        required: ['scores', 'evidence', 'overall_summary', 'top_3_fixes', 'improved_example'],
      },
    });

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      return { status: 502, body: { error: 'The evaluator returned an empty response. Please retry.' } };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return { status: 502, body: { error: 'Received malformed JSON from the evaluator. Please click Retry.' } };
    }

    const rawScores = Array.isArray(parsed.scores) ? parsed.scores : [];
    const scoreMap = new Map<CriterionKey, { score: number; justification: string }>();

    for (const entry of rawScores) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as Record<string, unknown>;
      const crit = CRITERION_ORDER.find(
        (c) => c.toLowerCase() === String(item.criterion ?? '').trim().toLowerCase()
      );
      if (!crit) continue;
      const numScore = Number(item.score);
      const clampedScore = Number.isFinite(numScore) ? Math.min(5, Math.max(1, Math.round(numScore))) : 1;
      const justification =
        typeof item.justification === 'string' && item.justification.trim()
          ? item.justification.trim()
          : 'Evaluated against the visible rubric criteria.';
      scoreMap.set(crit, { score: clampedScore, justification });
    }

    if (scoreMap.size !== 4) {
      return {
        status: 502,
        body: { error: 'Evaluation output was missing one or more rubric criterion scores. Please click Retry.' },
      };
    }

    const normalizedScores = CRITERION_ORDER.map((criterion) => ({
      criterion,
      score: scoreMap.get(criterion)!.score,
      justification: scoreMap.get(criterion)!.justification,
    }));

    const rawEvidence = Array.isArray(parsed.evidence) ? parsed.evidence : [];
    const seenQuotes = new Set<string>();
    const normalizedEvidence: Array<{
      id: string;
      quote: string;
      criterion: CriterionKey;
      issue: string;
      suggestion: string;
    }> = [];

    rawEvidence.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      const item = entry as Record<string, unknown>;
      const crit = CRITERION_ORDER.find(
        (c) => c.toLowerCase() === String(item.criterion ?? '').trim().toLowerCase()
      );
      if (!crit) return;

      const rawQuote = typeof item.quote === 'string' ? item.quote : '';
      const exactQuote = recoverExactSubstring(answer, rawQuote);
      if (!exactQuote) return;

      const dedupeKey = `${exactQuote}::${crit}`;
      if (seenQuotes.has(dedupeKey)) return;
      seenQuotes.add(dedupeKey);

      const issue = typeof item.issue === 'string' ? item.issue.trim() : '';
      const suggestion = typeof item.suggestion === 'string' ? item.suggestion.trim() : '';
      if (!issue || !suggestion) return;

      normalizedEvidence.push({
        id: `ev-${idx + 1}`,
        quote: exactQuote,
        criterion: crit,
        issue,
        suggestion,
      });
    });

    const overall_summary =
      typeof parsed.overall_summary === 'string' && parsed.overall_summary.trim()
        ? parsed.overall_summary.trim()
        : '';
    const top_3_fixes = Array.isArray(parsed.top_3_fixes)
      ? parsed.top_3_fixes.map((f) => String(f).trim()).filter(Boolean).slice(0, 3)
      : [];
    const improved_example =
      typeof parsed.improved_example === 'string' && parsed.improved_example.trim()
        ? parsed.improved_example.trim()
        : '';

    if (!overall_summary || top_3_fixes.length === 0 || !improved_example) {
      return {
        status: 502,
        body: { error: 'Evaluation output was incomplete. Please click Retry to run the evaluation again.' },
      };
    }

    const improvement_note =
      isRevision && typeof parsed.improvement_note === 'string' && parsed.improvement_note.trim()
        ? parsed.improvement_note.trim()
        : undefined;

    return {
      status: 200,
      body: {
        scores: normalizedScores,
        evidence: normalizedEvidence,
        overall_summary,
        top_3_fixes,
        improved_example,
        improvement_note,
        source: 'gemini',
      },
    };
  } catch (err) {
    const mapped = mapApiError(err);
    return { status: mapped.status, body: { error: mapped.message } };
  }
}

export async function createCustomRole(customRoleRaw: unknown, apiKeyOverride?: string): Promise<ApiResult> {
  try {
    const customRole = typeof customRoleRaw === 'string' ? customRoleRaw.trim() : '';
    if (!customRole || customRole.length < 2 || customRole.length > 80) {
      return {
        status: 400,
        body: { error: 'Please enter a valid target role (2–80 characters).' },
      };
    }

    const cacheKey = customRole.toLowerCase();
    const cached = customRoleCache.get(cacheKey);
    if (cached) {
      return { status: 200, body: cached };
    }

    if (!resolveApiKey(apiKeyOverride)) {
      return createCustomRoleLocally(customRole);
    }

    const ai = getGenAIClient(apiKeyOverride);
    const response = await generateWithRetryAndFallback(ai, {
      contents: `Create a tailored interview practice rubric and 5 mixed Behavioral and Technical practice questions for the target role: "${customRole}".
Use ONLY these exact 4 criterion names in the rubric: "Relevance", "Clarity & Structure", "Reasoning", "Use of Specific Examples".
For each criterion, provide a concise 1-line summary and crisp 1-line descriptions for level 1, level 3, and level 5 specific to "${customRole}".
For the 5 questions (mix of Behavioral and Technical), include a short focusHint, a realistic weak sample answer (demoWeakAnswer, ~40-65 words with typical candidate flaws like vagueness or missing reasoning), and a strong sample answer (demoStrongAnswer, ~90-120 words with clear structure, reasoning, and concrete specifics).`,
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          subtitle: { type: Type.STRING },
          rubric: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                key: { type: Type.STRING },
                summary: { type: Type.STRING },
                level1: { type: Type.STRING },
                level3: { type: Type.STRING },
                level5: { type: Type.STRING },
              },
              required: ['key', 'summary', 'level1', 'level3', 'level5'],
            },
          },
          questions: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                category: { type: Type.STRING },
                prompt: { type: Type.STRING },
                focusHint: { type: Type.STRING },
                demoWeakAnswer: { type: Type.STRING },
                demoStrongAnswer: { type: Type.STRING },
              },
              required: ['category', 'prompt', 'focusHint', 'demoWeakAnswer', 'demoStrongAnswer'],
            },
          },
        },
        required: ['subtitle', 'rubric', 'questions'],
      },
    });

    const rawText = (response.text ?? '').trim();
    if (!rawText) {
      return {
        status: 502,
        body: { error: 'Received an empty response while generating the custom role. Please retry.' },
      };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return { status: 502, body: { error: 'Could not parse generated role setup. Please retry.' } };
    }

    const rawRubric = Array.isArray(parsed.rubric) ? parsed.rubric : [];
    const rubricMap = new Map<CriterionKey, RubricInput>();
    for (const item of rawRubric) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, unknown>;
      const key = CRITERION_ORDER.find(
        (c) => c.toLowerCase() === String(r.key ?? '').trim().toLowerCase()
      );
      if (!key) continue;
      rubricMap.set(key, {
        key,
        summary: String(r.summary ?? '').trim(),
        level1: String(r.level1 ?? '').trim(),
        level3: String(r.level3 ?? '').trim(),
        level5: String(r.level5 ?? '').trim(),
      });
    }

    if (rubricMap.size !== 4) {
      return { status: 502, body: { error: 'Generated rubric was incomplete. Please retry.' } };
    }

    const rawQuestions = Array.isArray(parsed.questions) ? parsed.questions : [];
    const questions = rawQuestions
      .slice(0, 5)
      .map((item, idx) => {
        const q = (item ?? {}) as Record<string, unknown>;
        const catRaw = String(q.category ?? '').toLowerCase();
        const category: 'Behavioral' | 'Technical' = catRaw.includes('tech') ? 'Technical' : 'Behavioral';
        return {
          id: `custom-${idx + 1}`,
          category,
          prompt: String(q.prompt ?? '').trim(),
          focusHint: String(q.focusHint ?? '').trim(),
          demoWeakAnswer: String(q.demoWeakAnswer ?? '').trim(),
          demoStrongAnswer: String(q.demoStrongAnswer ?? '').trim(),
        };
      })
      .filter((q) => q.prompt.length > 0);

    if (questions.length < 5) {
      return { status: 502, body: { error: 'Generated question set was incomplete. Please retry.' } };
    }

    const rolePayload: Record<string, unknown> = {
      id: `custom-${Date.now()}`,
      title: customRole,
      subtitle:
        typeof parsed.subtitle === 'string' && parsed.subtitle.trim()
          ? parsed.subtitle.trim()
          : `Tailored rubric and practice questions for ${customRole}`,
      isCustom: true,
      source: 'gemini',
      rubric: CRITERION_ORDER.map((k) => ({
        ...rubricMap.get(k)!,
        label: k,
      })),
      questions,
    };

    if (customRoleCache.size >= 100) {
      const oldestKey = customRoleCache.keys().next().value;
      if (oldestKey) customRoleCache.delete(oldestKey);
    }
    customRoleCache.set(cacheKey, rolePayload);

    return { status: 200, body: rolePayload };
  } catch (err) {
    const mapped = mapApiError(err);
    return { status: mapped.status, body: { error: mapped.message } };
  }
}

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AiProviderAdapter, ResolvedAiProvider } from '../server/modules/ai/adapters.js';
import { runJsonWithRetryAndFallback } from '../server/modules/ai/aiService.js';
import {
  anonymizeParentText,
  buildChildAliases,
  buildClarificationPrompt,
  deanonymizeParentReply,
  findAmbiguousChildMentions,
} from '../server/modules/ai/parentAnonymizer.js';
import {
  EXAM_TIMETABLE_PROMPT_EXAMPLE,
  PLANNER_DRAFT_PROMPT_EXAMPLE,
  PLANNER_INSIGHTS_PROMPT_EXAMPLE,
  QUIZ_GENERATION_PROMPT_EXAMPLE,
  parseExamTimetableJson,
  parseGeneratedQuizJson,
  parseNaturalPlannerDraftJson,
  parsePlannerInsightsJson,
} from '../server/modules/ai/phase10bSchemas.js';
import {
  RESULT_EXTRACTION_SYSTEM_INSTRUCTION,
  RESULT_SLIP_PROMPT_EXAMPLE,
  parseAndValidateAiResultJson,
} from '../server/modules/ai/resultSlipAi.js';
import {
  findConflictingCourseRow,
  findDuplicateCourseRows,
  formatDuplicateVerifyError,
} from '../server/modules/results/duplicateCourses.js';

function makeProvider(
  id: string,
  name: string,
  providerType: 'groq' | 'openrouter' | 'gemini',
  model: string,
  priority: number,
): ResolvedAiProvider {
  return {
    id,
    name,
    providerType,
    model,
    apiKey: 'test-key-not-real',
    supportsVision: providerType === 'gemini',
    priority,
    source: 'db',
  };
}

describe('Fix 1: AI JSON parsing, prompt examples, retry once & provider fallback', () => {
  it('accepts planner draft when checkin.isSchoolDay (and other nullable fields) are omitted', () => {
    // Exact bad reply pattern seen in production: missing checkin.isSchoolDay
    const badReply = JSON.stringify({
      checkin: {
        energy: 'low',
      },
      exams: [
        {
          courseCode: 'csc201',
          kind: 'exam',
          title: 'Midterm test',
          dueDate: '2026-12-30',
        },
      ],
      summary: 'Marked low energy and added your midterm.',
    });

    const parsed = parseNaturalPlannerDraftJson(badReply);
    assert.equal(parsed.checkin?.isSchoolDay, null);
    assert.equal(parsed.checkin?.returnTime, null);
    assert.equal(parsed.checkin?.heavyDay, null);
    assert.equal(parsed.checkin?.energy, 'low');
    assert.equal(parsed.exams[0]?.courseCode, 'CSC201');
    assert.equal(parsed.exams[0]?.courseName, null);
    assert.equal(parsed.exams[0]?.notes, null);
  });

  it('accepts a bare quiz question array and wraps it into { title, questions }', () => {
    // Exact bad reply pattern seen in production: expected object, received array
    const bareArrayReply = JSON.stringify([
      {
        question: 'Which structure uses LIFO ordering?',
        options: ['Queue', 'Stack', 'Heap', 'Graph'],
        correctIndex: 1,
        topic: 'Stacks',
        explanation: 'Stacks pop the most recently pushed item first (Last In, First Out).',
      },
    ]);

    const parsed = parseGeneratedQuizJson(bareArrayReply);
    assert.equal(parsed.title, 'Practice Quiz');
    assert.equal(parsed.questions.length, 1);
    assert.equal(parsed.questions[0]?.courseCode, null);
    assert.equal(parsed.questions[0]?.correctIndex, 1);
  });

  it('handles code fences with brief surrounding prose', () => {
    const wrapped = [
      'Sure! Here is the JSON:',
      '```json',
      PLANNER_INSIGHTS_PROMPT_EXAMPLE,
      '```',
      'Let me know if you need anything else.',
    ].join('\n');

    const parsed = parsePlannerInsightsJson(wrapped);
    assert.ok(parsed.whyPlan.length > 0);
    assert.equal(parsed.topics[0]?.courseCode, 'CSC201');
  });

  it('still rejects unsafe/invalid values and never invents wrong answers', () => {
    // Wrong option count
    assert.throws(() =>
      parseGeneratedQuizJson(
        JSON.stringify({
          title: 'Bad Quiz',
          questions: [
            {
              question: 'Only three options?',
              options: ['A', 'B', 'C'],
              correctIndex: 0,
              topic: 'Test',
              courseCode: null,
              explanation: 'Should fail validation.',
            },
          ],
        }),
      ),
    );

    // Out-of-range correctIndex
    assert.throws(() =>
      parseGeneratedQuizJson(
        JSON.stringify([
          {
            question: 'Out of range answer index?',
            options: ['A', 'B', 'C', 'D'],
            correctIndex: 4,
            topic: 'Test',
            courseCode: null,
            explanation: 'Index 4 does not exist.',
          },
        ]),
      ),
    );

    // Invalid calendar date
    assert.throws(() =>
      parseNaturalPlannerDraftJson(
        JSON.stringify({
          checkin: null,
          exams: [
            {
              courseCode: 'CSC201',
              courseName: null,
              kind: 'exam',
              title: 'Invalid date test',
              dueDate: '2026-02-30',
              notes: null,
            },
          ],
          summary: 'Bad date.',
        }),
      ),
    );

    // Unexpected extra property rejected
    assert.throws(() =>
      parsePlannerInsightsJson(
        JSON.stringify({
          whyPlan: 'Good plan',
          topics: [],
          injectScript: 'alert(1)',
        }),
      ),
    );

    // Negative mark rejected on result slip
    assert.throws(() =>
      parseAndValidateAiResultJson(
        JSON.stringify({
          rows: [
            {
              courseCode: 'CSC201',
              courseName: 'Algorithms',
              creditValue: 3,
              caMark: -5,
              examMark: 40,
              finalMark: 35,
              grade: 'F',
            },
          ],
        }),
        { providerLabel: 'TestProvider' },
      ),
    );
  });

  it('keeps all 5 JSON prompt examples valid against their own parsers', () => {
    assert.ok(parseNaturalPlannerDraftJson(PLANNER_DRAFT_PROMPT_EXAMPLE).summary);
    assert.ok(parsePlannerInsightsJson(PLANNER_INSIGHTS_PROMPT_EXAMPLE).whyPlan);
    assert.equal(parseGeneratedQuizJson(QUIZ_GENERATION_PROMPT_EXAMPLE).questions.length, 1);
    assert.equal(parseExamTimetableJson(EXAM_TIMETABLE_PROMPT_EXAMPLE).exams.length, 1);
    const slip = parseAndValidateAiResultJson(RESULT_SLIP_PROMPT_EXAMPLE, {
      providerLabel: 'TestProvider',
    });
    assert.equal(slip.rows.length, 1);
    assert.ok(RESULT_EXTRACTION_SYSTEM_INSTRUCTION.includes('"printedGpaText"'));
  });

  it('retries the same provider once on bad JSON and succeeds', async () => {
    const p1 = makeProvider('1', 'Groq Primary', 'groq', 'llama-3.3-70b', 1);
    let calls = 0;
    const fakeAdapters: Record<'gemini' | 'huggingface' | 'groq' | 'openrouter', AiProviderAdapter> = {
      gemini: { generate: async () => ({ text: '' }) },
      huggingface: { generate: async () => ({ text: '' }) },
      openrouter: { generate: async () => ({ text: '' }) },
      groq: {
        generate: async (_provider, req) => {
          calls += 1;
          if (calls === 1) {
            return { text: '{"whyPlan": 123}' }; // invalid
          }
          // Second call should carry the validation feedback
          assert.ok(req.messages.some((m) => m.text.includes('previous reply')));
          return { text: PLANNER_INSIGHTS_PROMPT_EXAMPLE };
        },
      },
    };

    const res = await runJsonWithRetryAndFallback(
      [p1],
      { messages: [{ role: 'user', text: 'Explain plan' }] },
      parsePlannerInsightsJson,
      { adapters: fakeAdapters },
    );
    assert.equal(calls, 2);
    assert.equal(res.retriedSameProvider, true);
    assert.equal(res.usedFallback, false);
    assert.equal(res.providerName, 'Groq Primary');
  });

  it('falls back to next provider after 2 invalid JSON replies and names failed providers when all fail', async () => {
    const p1 = makeProvider('1', 'Groq Primary', 'groq', 'llama-3.3-70b', 1);
    const p2 = makeProvider('2', 'OpenRouter Backup', 'openrouter', 'qwen-2.5', 2);
    let groqCalls = 0;
    let orCalls = 0;

    const fallbackAdapters: Record<'gemini' | 'huggingface' | 'groq' | 'openrouter', AiProviderAdapter> = {
      gemini: { generate: async () => ({ text: '' }) },
      huggingface: { generate: async () => ({ text: '' }) },
      groq: {
        generate: async () => {
          groqCalls += 1;
          return { text: 'not json at all' };
        },
      },
      openrouter: {
        generate: async () => {
          orCalls += 1;
          return { text: QUIZ_GENERATION_PROMPT_EXAMPLE };
        },
      },
    };

    const okRes = await runJsonWithRetryAndFallback(
      [p1, p2],
      { messages: [{ role: 'user', text: 'Make quiz' }] },
      parseGeneratedQuizJson,
      { adapters: fallbackAdapters },
    );
    assert.equal(groqCalls, 2);
    assert.equal(orCalls, 1);
    assert.equal(okRes.usedFallback, true);
    assert.equal(okRes.providerName, 'OpenRouter Backup');

    // When all fail, error names BOTH providers and models
    const allFailAdapters: Record<'gemini' | 'huggingface' | 'groq' | 'openrouter', AiProviderAdapter> = {
      ...fallbackAdapters,
      openrouter: {
        generate: async () => ({ text: '{"bad": true}' }),
      },
    };
    await assert.rejects(
      () =>
        runJsonWithRetryAndFallback(
          [p1, p2],
          { messages: [{ role: 'user', text: 'Make quiz' }] },
          parseGeneratedQuizJson,
          { adapters: allFailAdapters },
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.ok(err.message.includes('Groq Primary (llama-3.3-70b)'));
        assert.ok(err.message.includes('OpenRouter Backup (qwen-2.5)'));
        return true;
      },
    );
  });
});

describe('Fix 2: Parent AI name swapping & ambiguity clarification', () => {
  it('swaps full, first, last names (any case), usernames, and matricules before leaving server', () => {
    const aliases = buildChildAliases([
      { id: 's1', displayName: 'Alice Ngono', username: 'alice_n24' },
      { id: 's2', displayName: 'Émile Tchakounté', username: 'emile_t' },
    ]);

    const currentMsg = "How is ALICE NGONO doing compared to émile's math grade? Matricule FE21A045 user alice_n24.";
    const historyMsg = 'Earlier you told me Ngono and TCHAKOUNTÉ studied 6 hours.';

    const outCurrent = anonymizeParentText(currentMsg, aliases);
    const outHistory = anonymizeParentText(historyMsg, aliases);
    const combined = `${outCurrent}\n${outHistory}`;

    // Real names, usernames, and matricules MUST NOT appear anywhere
    for (const forbidden of [
      'Alice',
      'alice',
      'ALICE',
      'Ngono',
      'ngono',
      'Émile',
      'émile',
      'Tchakounté',
      'TCHAKOUNTÉ',
      'alice_n24',
      'emile_t',
      'FE21A045',
    ]) {
      assert.equal(combined.includes(forbidden), false, `Found leaked token: ${forbidden} in ${combined}`);
    }

    assert.ok(outCurrent.includes('Child 1'));
    assert.ok(outCurrent.includes('Child 2'));
    assert.ok(outHistory.includes('Child 1'));
    assert.ok(outHistory.includes('Child 2'));
  });

  it('swaps Child 1 / Child 2 back to first names (and handles Child 10 without prefix collision)', () => {
    const students = Array.from({ length: 10 }, (_, idx) => ({
      id: `s${idx + 1}`,
      displayName: `Name${idx + 1} Family${idx + 1}`,
    }));
    const aliases = buildChildAliases(students);
    const reply = 'Child 1 studied 5 hours, while Child 10 studied 8 hours.';
    const shown = deanonymizeParentReply(reply, aliases);
    assert.equal(shown, 'Name1 studied 5 hours, while Name10 studied 8 hours.');
  });

  it('detects ambiguous shared first or last names and builds a clarification prompt instead of guessing', () => {
    const aliases = buildChildAliases([
      { id: 's1', displayName: 'Jean Mbarga', username: 'jean_m' },
      { id: 's2', displayName: 'Jean Ndong', username: 'jean_n' },
    ]);

    const amb = findAmbiguousChildMentions("How is Jean's GPA?", aliases);
    assert.equal(amb.length, 1);
    const prompt = buildClarificationPrompt(amb);
    assert.ok(prompt.includes('Jean Mbarga'));
    assert.ok(prompt.includes('Jean Ndong'));

    // Full name disambiguates cleanly (NOT ambiguous)
    const exact = findAmbiguousChildMentions('How is Jean Mbarga doing?', aliases);
    assert.equal(exact.length, 0);
    const anonymizedExact = anonymizeParentText('How is Jean Mbarga doing?', aliases);
    assert.equal(anonymizedExact, 'How is Child 1 doing?');
    assert.equal(anonymizedExact.includes('Jean'), false);
    assert.equal(anonymizedExact.includes('Mbarga'), false);

    // Even if two children share the first name, deanonymization uses full displayName to stay clear
    const disambiguatedReply = deanonymizeParentReply('Child 1 is on a 4-day streak.', aliases);
    assert.equal(disambiguatedReply, 'Jean Mbarga is on a 4-day streak.');
  });
});

describe('Fix 3: Duplicate course codes per semester result', () => {
  it('detects duplicates case-insensitively with trimmed spaces and exact 1-based row numbers', () => {
    const rows = [
      { id: 'g1', courseCode: 'CSC201' },
      { id: 'g2', courseCode: 'MATH101' },
      { id: 'g3', courseCode: ' csc201 ' },
    ];

    const dups = findDuplicateCourseRows(rows);
    assert.equal(dups.groups.length, 1);
    assert.deepEqual(dups.groups[0], {
      normalizedCode: 'CSC201',
      rowNumbers: [1, 3],
    });
    assert.ok(dups.rowMessages.get(2)?.includes('listed twice on your slip'));
    assert.ok(dups.rowMessages.get(2)?.includes('rows 1, 3'));
    assert.ok(formatDuplicateVerifyError(dups.groups).includes('listed twice on your slip'));
    assert.ok(formatDuplicateVerifyError(dups.groups).includes('rows 1, 3'));

    // Conflict check for add & edit
    const addConflict = findConflictingCourseRow(rows.slice(0, 2), '  csc201 ');
    assert.deepEqual(addConflict, { rowNumber: 1, normalizedCode: 'CSC201' });

    // Editing row g1 to keep its own code is allowed
    const selfEdit = findConflictingCourseRow(rows.slice(0, 2), 'csc201', 'g1');
    assert.equal(selfEdit, null);

    // Editing row g2 to collide with row g1 is blocked
    const otherEdit = findConflictingCourseRow(rows.slice(0, 2), 'CSC201', 'g2');
    assert.deepEqual(otherEdit, { rowNumber: 1, normalizedCode: 'CSC201' });
  });
});

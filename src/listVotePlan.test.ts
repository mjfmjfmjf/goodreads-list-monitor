import { describe, it, expect } from 'vitest';
import {
  HIGHEST_RATED_YEAR_LISTS,
  buildVoteActionPlan,
  buildVotePlan,
  compareTargetBooks,
  compareAnnualReportOrder,
  parseAnnualPublishedYear,
  pickPreferredIsbn,
  reasonTextForBook,
  type TargetBook,
} from './listVotePlan.ts';

function book(overrides: Partial<TargetBook> & { bookId: string }): TargetBook {
  return {
    workId: `w-${overrides.bookId}`,
    title: `Book ${overrides.bookId}`,
    author: 'Author',
    year: 2026,
    avgRating: 4.6,
    ratings: 2000,
    isbn13: `978${overrides.bookId}`,
    isbn10: null,
    preferredIsbn: `978${overrides.bookId}`,
    ...overrides,
  };
}

describe('listVotePlan', () => {
  it('contains the full 2010-2026 year list mapping', () => {
    expect(HIGHEST_RATED_YEAR_LISTS).toHaveLength(17);
    expect(HIGHEST_RATED_YEAR_LISTS.find((x) => x.year === 2010)?.listId).toBe('421599');
    expect(HIGHEST_RATED_YEAR_LISTS.find((x) => x.year === 2026)?.listId).toBe('419830');
  });

  it('prefers isbn13 over isbn10', () => {
    expect(pickPreferredIsbn('978111', '111')).toBe('978111');
    expect(pickPreferredIsbn('', '111')).toBe('111');
    expect(pickPreferredIsbn(null, '111')).toBe('111');
    expect(pickPreferredIsbn('  ', '  ')).toBeNull();
  });

  it('orders targets by avg desc, ratings desc, book_id asc', () => {
    const books = [
      book({ bookId: '20', avgRating: 4.5, ratings: 5000 }),
      book({ bookId: '10', avgRating: 4.7, ratings: 1000 }),
      book({ bookId: '30', avgRating: 4.7, ratings: 3000 }),
      book({ bookId: '15', avgRating: 4.7, ratings: 3000 }),
    ];
    expect([...books].sort(compareTargetBooks).map((b) => b.bookId)).toEqual(['15', '30', '10', '20']);
  });

  it('orders annual targets by ratings desc, avg desc, book_id desc', () => {
    const books = [
      book({ bookId: '20', avgRating: 4.9, ratings: 5000 }),
      book({ bookId: '10', avgRating: 4.7, ratings: 1000 }),
      book({ bookId: '30', avgRating: 4.7, ratings: 3000 }),
      book({ bookId: '15', avgRating: 4.7, ratings: 3000 }),
    ];
    expect([...books].sort(compareAnnualReportOrder).map((b) => b.bookId)).toEqual(['20', '30', '15', '10']);
  });

  it('parses publication years for any annual list year, not just the report window', () => {
    expect(parseAnnualPublishedYear('1942')).toBe(1942);
    expect(parseAnnualPublishedYear('1889.01.01')).toBe(1889);
    expect(parseAnnualPublishedYear('2026')).toBe(2026);
    expect(parseAnnualPublishedYear('Unknown')).toBeNull();
    expect(parseAnnualPublishedYear('')).toBeNull();
    expect(parseAnnualPublishedYear(null)).toBeNull();
  });

  it('formats reason text', () => {
    expect(reasonTextForBook({ ratings: 12345, avgRating: 4.567 })).toBe('ratings=12,345, avg=4.57');
  });

  it('builds vote plan with isbn-only pass 1 and budget cap', () => {
    const targets = [
      book({ bookId: '1' }),
      book({ bookId: '2', isbn13: null, isbn10: null, preferredIsbn: null }),
      book({ bookId: '3' }),
    ];
    const plan = buildVotePlan(2026, '419830', targets, 2);
    expect(plan.votableTargets.map((b) => b.bookId)).toEqual(['1', '3']);
    expect(plan.skippedMissingIsbn.map((s) => s.book.bookId)).toEqual(['2']);
  });

  it('builds action plan with additions and reorder for existing targets', () => {
    const targets = [
      book({ bookId: '1', avgRating: 4.9, ratings: 5000 }),
      book({ bookId: '2', avgRating: 4.8, ratings: 5000 }),
      book({ bookId: '3', avgRating: 4.7, ratings: 5000, isbn13: null, isbn10: null, preferredIsbn: null }),
    ];
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: targets,
      existingBooks: [
        { bookId: '2', title: 'Book 2', votes: 10, position: 5, reportedRank: 5 },
        { bookId: '99', title: 'Other', votes: 50, position: 1, reportedRank: 1 },
      ],
      myVotedBookIds: new Set(['99', '2']),
      voteBudget: 100,
    });

    expect(plan.votableTargets.map((b) => b.bookId)).toEqual(['1', '2']);
    expect(plan.additions.map((a) => a.bookId)).toEqual(['1']);
    expect(plan.additions[0].reasonText).toBe('ratings=5,000, avg=4.90');
    expect(plan.reorders).toEqual([
      { bookId: '2', title: 'Book 2', desiredPosition: 2, currentPosition: 5 },
    ]);
    // 99 is my vote but not in target; it has 50 votes so safe to remove
    expect(plan.removals).toEqual([
      { bookId: '99', title: 'Other', currentVotes: 50, reason: 'not_in_target', safeToRemove: true },
    ]);
    expect(plan.skippedMissingIsbn.map((s) => s.book.bookId)).toEqual(['3']);
  });

  it('skips a work already voted by others and fills the slot with the next candidate', () => {
    const targets = [
      book({ bookId: '1', workId: 'w1' }),
      book({ bookId: '2', workId: 'w2' }),
      book({ bookId: '3', workId: 'w3' }),
    ];
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: targets,
      existingBooks: [
        { bookId: '90', title: 'Book 1 (listed edition)', workId: 'w1', votes: 5, position: 1, reportedRank: 1 },
        { bookId: '91', workId: 'w2', votes: 1, position: 3, reportedRank: 3 },
      ],
      myVotedBookIds: new Set(['90', '91']),
      myVotesDetected: true,
      voteBudget: 2,
      annualEligibility: true,
    });

    expect(plan.votableTargets.map((b) => b.bookId)).toEqual(['91', '3']);
    expect(plan.additions.map((a) => [a.bookId, a.targetRank])).toEqual([['3', 2]]);
    expect(plan.reorders).toEqual([
      { bookId: '91', title: 'Book 2', desiredPosition: 1, currentPosition: 3 },
    ]);
    expect(plan.removals).toEqual([
      { bookId: '90', title: 'Book 1 (listed edition)', currentVotes: 5, reason: 'shared_work', safeToRemove: true },
    ]);
    expect(plan.notes.some((n) => n.includes('other voters'))).toBe(true);
  });

  it('keeps a sole vote and fills the remaining budget with absent works', () => {
    const targets = [book({ bookId: '1', workId: 'w1' }), book({ bookId: '2', workId: 'w2' })];
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: targets,
      existingBooks: [
        { bookId: '90', workId: 'w1', votes: 1, position: 3, reportedRank: 3 },
      ],
      myVotedBookIds: new Set(['90']),
      myVotesDetected: true,
      voteBudget: 2,
      annualEligibility: true,
    });

    expect(plan.votableTargets.map((b) => b.bookId)).toEqual(['90', '2']);
    expect(plan.reorders).toEqual([
      { bookId: '90', title: 'Book 1', desiredPosition: 1, currentPosition: 3 },
    ]);
    expect(plan.additions.map((a) => [a.bookId, a.targetRank])).toEqual([['2', 2]]);
    expect(plan.removals).toEqual([]);
  });

  it('does not add a second edition of a work already on the list, even without an ISBN', () => {
    const targets = [book({ bookId: '1', workId: 'w1', isbn13: null, isbn10: null, preferredIsbn: null })];
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: targets,
      existingBooks: [
        { bookId: '90', title: 'Book 1 (listed edition)', workId: 'w1', votes: 5, position: 3, reportedRank: 3 },
      ],
      myVotedBookIds: new Set(),
      myVotesDetected: true,
      annualEligibility: true,
    });

    expect(plan.additions).toEqual([]);
    expect(plan.skippedMissingIsbn).toEqual([]);
    expect(plan.reorders).toEqual([]);
  });

  it('removes extra sole votes for the same work and keeps one', () => {
    const targets = [book({ bookId: '1', workId: 'w1' })];
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: targets,
      existingBooks: [
        { bookId: '90', title: 'Book 1 (edition A)', workId: 'w1', votes: 1, position: 1, reportedRank: 1 },
        { bookId: '91', title: 'Book 1 (edition B)', workId: 'w1', votes: 1, position: 2, reportedRank: 2 },
      ],
      myVotedBookIds: new Set(['90', '91']),
      myVotesDetected: true,
      voteBudget: 1,
      annualEligibility: true,
    });

    expect(plan.votableTargets.map((b) => b.bookId)).toEqual(['90']);
    expect(plan.removals).toEqual([
      { bookId: '91', title: 'Book 1 (edition B)', currentVotes: 1, reason: 'duplicate_work', safeToRemove: true },
    ]);
  });

  it('never plans removal of every vote on the list', () => {
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: [],
      existingBooks: [
        { bookId: '90', title: 'Shared A', workId: 'w1', votes: 5, position: 2, reportedRank: 2 },
        { bookId: '91', title: 'Shared B', workId: 'w2', votes: 9, position: 1, reportedRank: 1 },
      ],
      myVotedBookIds: new Set(['90', '91']),
      myVotesDetected: true,
      voteBudget: 100,
      annualEligibility: true,
    });

    // 91 is best-ranked and is held back, so one vote always remains.
    expect(plan.removals.map((r) => r.bookId)).toEqual(['90']);
    expect(plan.notes.some((n) => n.includes('at least one vote stays'))).toBe(true);
  });

  it('does not spend budget on absent candidates with no ISBN', () => {
    const targets = [
      book({ bookId: '1', workId: 'w1' }),
      book({ bookId: '2', workId: 'w2', isbn13: null, isbn10: null, preferredIsbn: null }),
      book({ bookId: '3', workId: 'w3' }),
      book({ bookId: '4', workId: 'w4' }),
    ];
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: targets,
      existingBooks: [
        { bookId: '90', title: 'Book 1 (listed edition)', workId: 'w1', votes: 5, position: 1, reportedRank: 1 },
      ],
      myVotedBookIds: new Set(['90']),
      myVotesDetected: true,
      voteBudget: 2,
      annualEligibility: true,
    });

    expect(plan.votableTargets.map((b) => b.bookId)).toEqual(['3', '4']);
    expect(plan.skippedMissingIsbn.map((s) => s.book.bookId)).toEqual(['2']);
  });

  it('marks removal unsafe when it would leave zero votes', () => {
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: [book({ bookId: '1' })],
      existingBooks: [{ bookId: '99', votes: 1, position: 1, reportedRank: 1 }],
      myVotedBookIds: new Set(['99']),
    });
    expect(plan.removals[0].safeToRemove).toBe(false);
  });

  it('sorts removals by most voters first', () => {
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: [],
      existingBooks: [
        { bookId: 'a', votes: 5, position: 1, reportedRank: 1 },
        { bookId: 'b', votes: 100, position: 2, reportedRank: 2 },
        { bookId: 'c', votes: 20, position: 3, reportedRank: 3 },
      ],
      myVotedBookIds: new Set(['a', 'b', 'c']),
    });
    expect(plan.removals.map((r) => r.bookId)).toEqual(['b', 'c', 'a']);
  });
});

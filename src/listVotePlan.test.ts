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

  it('votes the listed edition instead of adding a duplicate edition of the same work', () => {
    const targets = [book({ bookId: '1', workId: 'w1', ratings: 5000 })];
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: targets,
      existingBooks: [
        { bookId: '90', title: 'Book 1 (other edition)', workId: 'w1', votes: 20, position: 3, reportedRank: 3, isbn13: '9780000000090' },
      ],
      myVotedBookIds: new Set(['99']),
      myVotesDetected: true,
    });

    expect(plan.additions).toEqual([
      {
        bookId: '90',
        title: 'Book 1 (other edition)',
        preferredIsbn: '9780000000090',
        reasonText: 'ratings=5,000, avg=4.60',
        targetRank: 1,
        source: 'listed_edition',
      },
    ]);
    expect(plan.additions.some((a) => a.bookId === '1')).toBe(false);
    expect(plan.reorders).toEqual([]);
  });

  it('keeps the vote for the listed edition when it is already voted', () => {
    const targets = [book({ bookId: '1', workId: 'w1' })];
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: targets,
      existingBooks: [
        { bookId: '90', title: 'Book 1 (other edition)', workId: 'w1', votes: 20, position: 3, reportedRank: 3 },
      ],
      myVotedBookIds: new Set(['90']),
      myVotesDetected: true,
    });

    expect(plan.additions).toEqual([]);
    expect(plan.reorders).toEqual([
      { bookId: '90', title: 'Book 1 (other edition)', desiredPosition: 1, currentPosition: 3 },
    ]);
    expect(plan.removals).toEqual([]);
  });

  it('removes extra votes for the same target work as duplicates', () => {
    const targets = [book({ bookId: '1', workId: 'w1' })];
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: targets,
      existingBooks: [
        { bookId: '90', title: 'Book 1 (edition A)', workId: 'w1', votes: 20, position: 3, reportedRank: 3 },
        { bookId: '91', title: 'Book 1 (edition B)', workId: 'w1', votes: 1, position: 4, reportedRank: 4 },
      ],
      myVotedBookIds: new Set(['90', '91']),
      myVotesDetected: true,
    });

    expect(plan.reorders.map((r) => r.bookId)).toEqual(['90']);
    expect(plan.removals).toEqual([
      { bookId: '91', title: 'Book 1 (edition B)', currentVotes: 1, reason: 'duplicate_work', safeToRemove: true },
    ]);
    expect(plan.additions).toEqual([]);
  });

  it('skips a listed edition with no ISBN rather than adding a duplicate', () => {
    const targets = [book({ bookId: '1', workId: 'w1' })];
    const plan = buildVoteActionPlan({
      year: 2026,
      listId: '419830',
      targetBooks: targets,
      existingBooks: [
        { bookId: '90', title: 'Book 1 (no isbn)', workId: 'w1', votes: 20, position: 3, reportedRank: 3 },
      ],
      myVotedBookIds: new Set(['99']),
      myVotesDetected: true,
    });

    expect(plan.additions).toEqual([]);
    expect(plan.skippedMissingIsbn.map((s) => [s.book.bookId, s.reason])).toEqual([
      ['1', 'listed_edition_missing_isbn'],
    ]);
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

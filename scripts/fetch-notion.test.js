// node scripts/fetch-notion.test.js
const assert = require('assert');
const { mapArticle, mapProject } = require('./fetch-notion');

const rt = t => [{ plain_text: t }];

const review = mapArticle({ id: 'a1', properties: {
  Name: { title: rt('듄: 파트2') }, Slug: { rich_text: rt('dune2') },
  Category: { select: { name: '리뷰' } }, Rating: { number: 4 },
  Date: { date: { start: '2026-12-01' } }, Tags: { multi_select: [] }
}});
assert.deepStrictEqual([review.category, review.rating, review.url], ['review', 4, '/articles/dune2.html']);

const note = mapArticle({ id: 'a2', properties: { Name: { title: rt('Epipolar') }, Category: { select: null } } });
assert.deepStrictEqual([note.category, note.rating, note.url], ['note', null, '#']);

const game = mapProject({ id: 'p1', properties: {
  제목: { title: rt('사과사과게임') }, 한줄소개: { rich_text: rt('퍼즐') },
  상태: { status: { name: 'Live' } }, '다중 선택': { multi_select: [{ name: 'Game' }] },
  URL: { url: 'https://jikeho.com/appleapple/' }
}});
assert.deepStrictEqual(game, { id: 'p1', name: '사과사과게임', description: '퍼즐', status: 'Live', tags: ['Game'], url: 'https://jikeho.com/appleapple/' });

assert.strictEqual(mapProject({ id: 'p2', properties: {} }).status, '예정');
console.log('ok');

import assert from 'node:assert/strict'
import { participantQuizPayload } from '../src/lib/participantQuizPayload.ts'

for (const value of [null, undefined, {}, { generating: true }, { message: 'Unavailable' }, { quiz: {} }]) {
  assert.equal(participantQuizPayload(value, 'round-2'), null)
}
const ready = { quiz: { question_id: 'round-2', requested_type: 'writing' }, items: [], answers: [], attempt: null }
assert.equal(participantQuizPayload(ready, 'round-2'), ready)
assert.equal(participantQuizPayload(ready, 'round-1'), null)
assert.equal(participantQuizPayload({ ...ready, items: undefined }, 'round-2'), null)
assert.equal(participantQuizPayload({ ...ready, answers: undefined }, 'round-2'), null)
const item={id:'item',type:'multiple_choice',prompt_text:'Choose one.',options:['Yes','No'],pair_prompts:[]}
assert.equal(participantQuizPayload({...ready,items:[item]},'round-2')?.items[0],item)
for (const broken of [null,{}, {...item,prompt_text:{}},{...item,options:[{}]},{...item,pair_prompts:[null]},{...item,type:'unexpected'}]) {
  assert.equal(participantQuizPayload({...ready,items:[broken]},'round-2'),null)
}
for (const broken of [null,{}, {item_id:'item',answer_text:{}},{item_id:'item',answer_values:[null]}]) {
  assert.equal(participantQuizPayload({...ready,answers:[broken]},'round-2'),null)
}
const layout = {
  groups: [{ title: 'Read this', text: 'A shared passage.' }],
  pages: [{ number: 1, image: 'https://example.test/exam.jpg', width: 595, height: 842 }],
  items: [{ number: '1', originalNumber: '19', group: 0, page: 1, x: 0.2, y: 0.5, labels: ['A', 'B'] }],
}
const exam = { ...ready, items: [item], quiz: { ...ready.quiz, original_exam: layout } }
assert.equal(participantQuizPayload(exam, 'round-2'), exam)
assert.equal(participantQuizPayload({ ...exam, quiz: { ...exam.quiz, original_exam: { ...layout, pages: [] } } }, 'round-2'), null)
assert.equal(participantQuizPayload({ ...exam, quiz: { ...exam.quiz, original_exam: { ...layout, items: [{ ...layout.items[0], page: 5 }] } } }, 'round-2'), null)
console.log('PASS: preparing/error/malformed/stale responses cannot enter quiz render state; ready response accepted.')

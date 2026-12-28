import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import ts from 'typescript'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { parsePins, pinColor, pinLabel } from '../src/lib/hotspot.ts'
import { handoffText } from '../src/lib/handoffText.ts'

test('an active hotspot counts each student with a valid pin, without showing a marker total', () => {
  const source = readFileSync(new URL('../src/components/QuestionResult.tsx', import.meta.url), 'utf8')
  const code = source.slice(source.indexOf('function HotspotResults('), source.indexOf('const BOARD_FORMAT_LABELS'))
  const compiled = ts.transpile(code, { jsx: ts.JsxEmit.React, target: ts.ScriptTarget.ES2022 })
  const question = { id: 'question', session_id: 'class', title: '圖上點選', status: 'active', hotspot_live: true, max_pins: 3 }
  const result = { question, imageUrl: 'fixture.jpg', answers: [] }
  const render = new Function('React', 'useState', 'usePresenterLocale', 'usePresenterText', 'useHotspotResult', 'parsePins', 'pinColor', 'pinLabel', 'handoffText', 'ArrowsOut', 'HotspotImage', compiled + '\nreturn HotspotResults')
  const Panel = render(React, React.useState, () => 'zh-TW', () => key => key, () => ({ result }),
    parsePins, pinColor, pinLabel, handoffText, () => null, () => null)
  const html = () => renderToStaticMarkup(React.createElement(Panel, { question, answers: [], anonymousEnabled: true }))
  assert.match(html(), /已作答 0 人/)
  result.answers = [
    { participant_id: 'first', participant_name: '同名', answer_values: ['0.1000,0.2000'] },
    { participant_id: 'empty', participant_name: '空白', answer_values: [] },
  ]
  assert.match(html(), /已作答 1 人/)
  result.answers[0].answer_values.push('0.2000,0.2000', '0.3000,0.2000')
  assert.match(html(), /已作答 1 人/)
  result.answers.push({ participant_id: 'second', participant_name: '同名', answer_values: ['0.2000,0.3000'] })
  assert.match(html(), /已作答 2 人/)
  assert.doesNotMatch(html(), /個標記|hotspotTally/)
})

test('the new classroom controls and student notices have their own translations', () => {
  const presenterKeys = ['expandJoin', 'restore', 'hotspotRespondents', 'pausePins', 'resumePins', 'awardArea', 'markRemaining', 'groupPoints', 'splitDevices', 'manualScore', 'downloadAllowed', 'originalExam', 'survey', 'timeLimit']
  const studentKeys = ['gradeWaiting', 'surveySent', 'required', 'other', 'correct', 'tryAgain']
  for (const locale of ['zh-TW', 'zh-CN', 'ja', 'ko', 'es', 'fr', 'de', 'vi']) {
    for (const key of [...presenterKeys, ...studentKeys]) {
      assert.notEqual(handoffText(locale, key), handoffText('en', key), `${locale}: ${key}`)
    }
    assert.match(handoffText(locale, 'hotspotRespondents', { n: 2 }), /2/)
  }
  for (const locale of ['th', 'id', 'my']) {
    for (const key of studentKeys) assert.notEqual(handoffText(locale, key), handoffText('en', key), `${locale}: ${key}`)
  }
})

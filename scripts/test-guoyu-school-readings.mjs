import assert from 'node:assert/strict'
import test from 'node:test'
import {
  guoyuSchoolAnnotationScope, guoyuSchoolReadings, parseGuoyuSchoolAnnotation,
} from '../supabase/functions/_shared/guoyu-school-readings.ts'

test('school scope uses full ruby only for elementary, and vocabulary for secondary', () => {
  assert.equal(guoyuSchoolAnnotationScope('guoyu108', 'g3'), 'full')
  assert.equal(guoyuSchoolAnnotationScope('guoyu108', 'j2'), 'vocabulary')
  assert.equal(guoyuSchoolAnnotationScope('guoyu108', 'h3'), 'vocabulary')
  assert.equal(guoyuSchoolAnnotationScope('collegeChinese', 'freshman'), null)
})

test('different senses of 行、長、樂 use the readings of the checked words; isolated polyphones stay unresolved', () => {
  const text = '銀行、行走、校長、長大、音樂、快樂、行。'
  const candidates = new Map([['行'.codePointAt(0), ['ㄒㄧㄥˊ', 'ㄏㄤˊ']]])
  const { readings, unresolved } = guoyuSchoolReadings(text, null, candidates)
  assert.deepEqual(readings, [
    'ㄧㄣˊ', 'ㄏㄤˊ', '', 'ㄒㄧㄥˊ', 'ㄗㄡˇ', '', 'ㄒㄧㄠˋ', 'ㄓㄤˇ', '',
    'ㄓㄤˇ', 'ㄉㄚˋ', '', 'ㄧㄣ', 'ㄩㄝˋ', '', 'ㄎㄨㄞˋ', 'ㄌㄜˋ', '', '', '',
  ])
  assert.deepEqual(unresolved, [{ character: '行', at: 18 }])
})

test('secondary annotation preserves line breaks and annotates only the selected vocabulary', () => {
  const text = '參觀博物館。\n提前集合。'
  const { readings, unresolved } = guoyuSchoolReadings(text, ['博物館'], new Map())
  assert.deepEqual(readings, ['', '', 'ㄅㄛˊ', 'ㄨˋ', 'ㄍㄨㄢˇ', '', '', '', '', '', '', ''])
  assert.deepEqual(unresolved, [])
  const annotation = JSON.stringify({ scheme: 'guoyu-school-zhuyin', readings })
  assert.deepEqual(parseGuoyuSchoolAnnotation(annotation, text), readings)
  assert.equal(parseGuoyuSchoolAnnotation(annotation, '課文不一致。'), null)
})

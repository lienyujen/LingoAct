const otherPattern = /^(?:(?:\([A-Zアイウエオ\d]+\)|[A-Zアイウエオ\d]+[.)、])\s*)?(?:その他|そのほか|其他|其它|other)(?=$|\s|[(:_])/i

export function surveyOtherOption(options: string[], configured?: string | null) {
  if (configured && options.includes(configured)) return configured
  return options.find(option => otherPattern.test(option.normalize('NFKC').trim()))
}

export function surveyOtherNeedsText(option: string | undefined) {
  return Boolean(option && /請說明|請填寫|请说明|请填写|please specify|記入してください|具体的に|自由記入/i.test(option))
}

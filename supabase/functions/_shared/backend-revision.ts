// Add a revision when an installed project needs changing. List the functions
// affected by shared helpers too, so a project can skip desktop-only releases.
export const backendRevisions = [
  { revision: 1, functions: ['presenter-action', 'participant-action'], schema: false, features: ['拍照描述', '自訂測驗'] },
  { revision: 2, functions: ['presenter-action', 'participant-action', 'analyze-question', 'analyze-session'], schema: true, features: ['口語表達', '圖上點選', '分組加分', '檔案分享', '問卷'] },
  { revision: 3, functions: [], schema: true, features: ['同名裝置重新合併'] },
  { revision: 4, functions: ['presenter-action'], schema: true, features: ['自訂測驗預覽'] },
  { revision: 5, functions: ['presenter-action'], schema: true, features: ['自訂測驗素材'] },
  { revision: 6, functions: ['presenter-action', 'participant-action'], schema: true, features: ['原卷重派'] },
  { revision: 7, functions: ['presenter-action', 'participant-action'], schema: false, features: ['混合題型與出題方向'] },
  { revision: 8, functions: ['presenter-action', 'participant-action'], schema: false, features: ['原卷 AI 補答'] },
  { revision: 9, functions: ['presenter-action', 'participant-action'], schema: false, features: ['原卷圖文題組與配分'] },
  { revision: 10, functions: ['participant-action'], schema: false, features: ['原卷學生總評'] },
  { revision: 11, functions: ['presenter-action', 'participant-action', 'analyze-session'], schema: false, features: ['原問卷照派'] },
  { revision: 12, functions: ['presenter-action', 'participant-action'], schema: false, features: ['多語測驗及程度設定'] },
]

export const backendStatusSlug = 'backend-update-status'
export const backendRevision = backendRevisions.at(-1)?.revision ?? 0

export function backendUpdatePlan(installed: number) {
  const pending = backendRevisions.filter((entry) => entry.revision > installed)
  return {
    functions: [...new Set(pending.flatMap((entry) => entry.functions))],
    schema: pending.some((entry) => entry.schema),
    features: [...new Set(pending.flatMap((entry) => entry.features))],
  }
}

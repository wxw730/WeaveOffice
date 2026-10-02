import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import { detectEditorUiMode } from './editor-ui-mode'

/** Detail-page-only layout/keyboard state. Never changes the editor plugin mode. */
export function useDetailViewport() {
  const uiMode = detectEditorUiMode()
  const compactQuery = window.matchMedia('(max-width: 768px)')
  const compact = ref(compactQuery.matches)
  const height = ref<number | null>(null)
  const visualViewport = window.visualViewport

  function update(): void {
    compact.value = compactQuery.matches
    // Browser pinch zoom is not a keyboard resize: do not shrink the workbench.
    height.value = uiMode === 'mobile' && visualViewport && Math.abs(visualViewport.scale - 1) < 0.01
      ? visualViewport.height
      : null
  }

  onMounted(() => {
    update()
    window.addEventListener('resize', update)
    visualViewport?.addEventListener('resize', update)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('resize', update)
    visualViewport?.removeEventListener('resize', update)
  })

  return {
    uiMode,
    compact,
    viewportStyle: computed(() => height.value === null ? {} : {
      '--editor-viewport-height': `${height.value}px`,
    }),
  }
}

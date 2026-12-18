import { defineAsyncComponent, h } from 'vue';
import EditorFallback from './EditorFallback.vue';

/**
 * Éditeur Monaco chargé à la demande (arène et match), avec un état de
 * chargement et un état d'erreur au lieu d'une zone vide (#68).
 */
export const LazyCodeEditor = defineAsyncComponent({
  loader: () => import('./CodeEditor.vue'),
  loadingComponent: EditorFallback,
  errorComponent: { render: () => h(EditorFallback, { failed: true }) },
  delay: 150,
  timeout: 30000,
});

// Runs in the page's own JS world. Framework internals (React fibers, Vue
// instances) hang off DOM nodes as JS properties that the isolated content
// script cannot see, so the picker asks this script through a DOM event:
// it marks the element with data-element-picker-probe and reads data-element-picker-probe-result.
(() => {
  if (window.__elementPickerProbe) return;
  window.__elementPickerProbe = true;

  const MAX_COMPONENTS = 6;
  // Router, boundary and provider wrappers are never the component the user means.
  const FRAMEWORK_COMPONENT =
    /^(SegmentViewNode|SegmentStateProvider|InnerLayoutRouter|OuterLayoutRouter|RenderFromTemplateContext|(Inner)?ScrollAndFocusHandler|Redirect(Error)?Boundary|(Dev)?(Root)?HTTPAccessFallback(Error)?Boundary|LoadingBoundary|ErrorBoundary(Handler)?|AppRouter|Router|ServerRoot|Root|HotReload|AppDevOverlay\w*|ReactDevOverlay|Client(Page|Segment)Root|Suspense|Fragment|StrictMode|Activity|ViewTransition|\w*Provider|\w*Context|Primitive\.\w+|Slot(Clone)?|Presence|Portal)$/;
  // Stack frames inside React or the bundler's own runtime say nothing about the user's code.
  const FRAMEWORK_FRAME =
    /node_modules|react-dom|react-jsx|react-stack|react\.(development|production)|\/react(-dom)?@|\/chunk-|\.vite\/deps|next[_/]dist|turbopack|webpack[-_/]runtime|\/_next\/static\/chunks\//;

  function componentName(type) {
    if (!type) return null;
    if (typeof type === 'function') return type.displayName || type.name || null;
    if (typeof type === 'object') {
      return (
        type.displayName ||
        componentName(type.render) || // forwardRef
        componentName(type.type) || // memo
        null
      );
    }
    return null;
  }

  function cleanLocation(url, line) {
    let file = String(url);
    try {
      const parsed = new URL(file, location.href);
      file = parsed.origin === location.origin ? parsed.pathname : parsed.href.split('?')[0];
    } catch {
      file = file.split('?')[0];
    }
    file = file.replace(/^\/@fs/, '').replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, '');
    return line ? `${file}:${line}` : file;
  }

  // React 19 dropped _debugSource; the JSX call site is only in an Error stack.
  function locationFromStack(stack) {
    if (typeof stack !== 'string') return null;
    for (const line of stack.split('\n')) {
      const match = line.match(/\(?((?:https?|webpack-internal|file|rsc):\/\/[^\s)]+?):(\d+):\d+\)?\s*$/);
      if (!match) continue;
      if (FRAMEWORK_FRAME.test(match[1])) continue;
      return `${cleanLocation(match[1], match[2])} (line is from the dev bundle, approximate)`;
    }
    return null;
  }

  function probeReact(el) {
    const key = Object.keys(el).find(
      (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
    );
    if (!key) return null;
    const components = [];
    let source = null;
    for (let fiber = el[key], depth = 0; fiber && depth < 200; fiber = fiber.return, depth++) {
      if (!source) {
        if (fiber._debugSource?.fileName) {
          source = cleanLocation(fiber._debugSource.fileName, fiber._debugSource.lineNumber);
        } else if (fiber._debugStack?.stack) {
          source = locationFromStack(fiber._debugStack.stack);
        }
      }
      if (typeof fiber.type === 'string') continue;
      const name = componentName(fiber.type);
      if (
        name &&
        !FRAMEWORK_COMPONENT.test(name) &&
        components[components.length - 1] !== name &&
        components.length < MAX_COMPONENTS
      ) {
        components.push(name);
      }
    }
    return { framework: 'React', components, source };
  }

  function probeVue(el) {
    let node = el;
    let instance = null;
    while (node && !instance) {
      instance = node.__vueParentComponent || null;
      node = node.parentElement;
    }
    if (!instance) return null;
    const components = [];
    let source = null;
    for (let cur = instance, depth = 0; cur && depth < 200; cur = cur.parent, depth++) {
      const type = cur.type || {};
      if (!source && type.__file) source = type.__file;
      const name = type.__name || type.name;
      if (name && components.length < MAX_COMPONENTS) components.push(name);
    }
    return { framework: 'Vue', components, source };
  }

  document.addEventListener(
    'element-picker-probe',
    () => {
      for (const el of document.querySelectorAll('[data-element-picker-probe]')) {
        let result = null;
        try {
          result = probeReact(el) || probeVue(el);
        } catch {
          result = null;
        }
        el.setAttribute('data-element-picker-probe-result', JSON.stringify(result));
      }
    },
    true,
  );
})();

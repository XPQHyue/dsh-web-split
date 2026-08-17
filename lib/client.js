/**
 * dsh-web-split 浏览器端 bundle(单文件,经 __ModuleLoader__ 加载)。
 *
 * 界面:
 *  - sidebar.footer.action / conversation.session.header.actions:鲸鱼按钮,
 *    点击在 DSH 右侧开/关分屏面板(Ctrl/中键点击 = 新标签页打开网页版);
 *  - shell.overlay:右侧分屏面板,iframe 嵌入本地反向代理(DeepSeek 网页版),
 *    图层点击穿透,不遮挡左侧 DSH。
 *
 * 数据通道:
 *  - fetch('/dsw-proxy-port')(webServer 同源路由)→ 代理地址;
 *  - 无 Typert RPC,纯客户端状态。
 * 样式使用 --dsw-* 主题变量,跟随全局亮/暗主题。
 */

window.__ModuleLoader__.load({
  id: 'dsh-web-split',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    const React = require('react')

    // ── 样式 ────────────────────────────────────────────────────────────────
    const css = [
      '/* dsh-web-split: 分屏面板与按钮 */',
      '.dsw-websw{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;color:var(--dsw-alias-label-secondary,#9ca3af);background:transparent;border:none;cursor:pointer;text-decoration:none;transition:background .15s ease,color .15s ease;flex:none}',
      '.dsw-websw:hover{background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,#f3f4f6)}',
      '.dsw-websw:active{background:var(--dsw-alias-bg-layer-2,rgba(128,128,128,.22))}',
      '.dsw-websw.active{color:var(--dsw-alias-brand-primary,#4D6BFE);background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.14))}',
      '.dsw-websw:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4D6BFE);outline-offset:-1px}',
      '.dsw-websw svg{width:18px;height:18px;display:block}',
      '.dsw-websw.wide{width:auto;padding:0 10px;gap:8px;justify-content:flex-start;font-size:13px;font-weight:500}',
      '.dsw-websw.wide span{line-height:1}',
      '.dsw-web-panel{position:fixed;top:0;right:0;bottom:0;width:min(46vw,760px);min-width:340px;height:100%;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,#0f1115);border-left:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.2));box-shadow:-8px 0 24px rgba(0,0,0,.18);z-index:60;pointer-events:auto}',
      '.dsw-web-panel-head{display:flex;align-items:center;gap:10px;padding:0 12px;height:42px;flex:none;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.2))}',
      '.dsw-web-panel-title{display:inline-flex;align-items:center;gap:7px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary,#f3f4f6);flex:1;min-width:0}',
      '.dsw-web-panel-link{font-size:12px;color:var(--dsw-alias-label-secondary,#9ca3af);text-decoration:none;flex:none;cursor:pointer}',
      '.dsw-web-panel-link:hover{color:var(--dsw-alias-label-primary,#f3f4f6);text-decoration:underline}',
      '.dsw-web-panel-close{width:28px;height:28px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#9ca3af);font-size:14px;cursor:pointer;flex:none}',
      '.dsw-web-panel-close:hover{background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.14));color:var(--dsw-alias-label-primary,#f3f4f6)}',
      '.dsw-web-panel-frame{flex:1;width:100%;border:0;background:#fff;min-height:0}',
      '.dsw-web-panel-empty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;color:var(--dsw-alias-label-secondary,#9ca3af);font-size:13px;padding:16px;text-align:center}',
      '.dsw-web-panel-detail{font-size:11px;color:var(--dsw-alias-label-secondary,#9ca3af);max-width:90%;word-break:break-all;opacity:.85}',
      '.dsw-websw-badge-sm{width:16px;height:16px;border-radius:50%;background:#4D6BFE;color:#fff;font-size:9px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;flex:none}',
    ].join('\n')
    const cssTagId = 'dsh-web-split/client.css'
    if (typeof document !== 'undefined' && document.querySelector('style[data-plugin-css="' + cssTagId + '"]') === null) {
      const tag = document.createElement('style')
      tag.dataset.plugin = 'dsh-web-split'
      tag.dataset.pluginCss = cssTagId
      tag.textContent = css
      document.head.appendChild(tag)
    }

    // ── 插件主体 ────────────────────────────────────────────────────────────

    function apply(ctx) {
      const slots = ctx.get('slots')
      if (slots === undefined) return
      const WEB_URL = 'https://chat.deepseek.com/'

      // 面板开/关共享状态(两个按钮 + 面板三处同步)。
      let open = false
      const listeners = new Set()
      const setOpen = (v) => { open = v; listeners.forEach((fn) => fn(open)) }
      function useOpen() {
        const [v, setV] = React.useState(open)
        React.useEffect(() => { listeners.add(setV); return () => listeners.delete(setV) }, [])
        return v
      }

      // 代理地址(经同源 webServer 路由获取,只取一次)。
      let proxyInfo = null
      const infoListeners = new Set()
      function useProxyInfo() {
        const [v, setV] = React.useState(proxyInfo)
        React.useEffect(() => { infoListeners.add(setV); return () => infoListeners.delete(setV) }, [])
        return v
      }
      ctx.effect(() => {
        let cancelled = false
        let attempts = 0
        const MAX_ATTEMPTS = 40
        const attempt = () => {
          if (cancelled) return
          fetch('/dsw-proxy-port').then((r) => {
            if (!r.ok) throw new Error('HTTP ' + r.status)
            return r.json()
          }).then((data) => {
            if (cancelled) return
            if (data && typeof data.url === 'string') {
              proxyInfo = data
              infoListeners.forEach((fn) => fn(proxyInfo))
            } else if (attempts < MAX_ATTEMPTS) {
              attempts += 1
              setTimeout(attempt, 1500)
            } else {
              proxyInfo = data || { url: null, detail: 'proxy not ready after retries' }
              infoListeners.forEach((fn) => fn(proxyInfo))
            }
          }).catch(() => {
            if (cancelled) return
            if (attempts < MAX_ATTEMPTS) {
              attempts += 1
              setTimeout(attempt, 1500)
            } else {
              proxyInfo = { url: null, detail: 'fetch /dsw-proxy-port failed' }
              infoListeners.forEach((fn) => fn(proxyInfo))
            }
          })
        }
        attempt()
        return () => { cancelled = true }
      }, 'dsh-web-split: proxy info')

      const whale = React.createElement('svg', {
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        React.createElement('path', { d: 'M3 13.2 C3.4 8.8 7 6 11.5 6 C15.6 6 19 8.8 20.4 12.6' }),
        React.createElement('path', { d: 'M3 13.2 C3.6 16 6 17.6 9.2 17.6 L14.8 17.6 C17.2 17.6 19.3 16.2 20.1 14' }),
        React.createElement('path', { d: 'M20.2 13 L23.2 10.9' }),
        React.createElement('path', { d: 'M20.2 13 L22.9 15.5' }),
        React.createElement('path', { d: 'M7.2 10.4 h0.01' }))

      const toggle = (e) => {
        if (e.ctrlKey || e.metaKey || e.shiftKey || e.button === 1) return
        e.preventDefault()
        setOpen(!open)
      }

      // 1) 侧边栏底部按钮。
      ctx.effect(() => slots.inject('sidebar.footer.action', () => slots.register(
        { name: 'sidebar.footer.action', id: 'ds-web-switch', order: 30, label: '网页版' },
        (props) => {
          const isOpen = useOpen()
          return React.createElement('a', {
            href: WEB_URL,
            target: '_blank',
            rel: 'noopener noreferrer',
            className: (props.wide ? 'dsw-websw wide' : 'dsw-websw') + (isOpen ? ' active' : ''),
            onClick: toggle,
            'aria-label': 'DeepSeek 网页版（在 DSH 内分屏打开）',
            title: 'DeepSeek 网页版：在 DSH 内分屏打开（Ctrl/中键点击可在新标签页打开）',
          }, props.wide
            ? [whale, React.createElement('span', { key: 't' }, '网页版')]
            : whale)
        },
      )), 'dsh-web-split: footer')

      // 2) 会话头部按钮。
      ctx.effect(() => slots.inject('conversation.session.header.actions', () => slots.register(
        { name: 'conversation.session.header.actions', id: 'ds-web-switch', order: 30, label: '网页版' },
        () => {
          const isOpen = useOpen()
          return React.createElement('a', {
            href: WEB_URL,
            target: '_blank',
            rel: 'noopener noreferrer',
            className: 'dsw-websw' + (isOpen ? ' active' : ''),
            onClick: toggle,
            'aria-label': 'DeepSeek 网页版（在 DSH 内分屏打开）',
            title: 'DeepSeek 网页版：在 DSH 内分屏打开（Ctrl/中键点击可在新标签页打开）',
          }, whale)
        },
      )), 'dsh-web-split: header')

      // 3) 分屏面板(overlay 图层点击穿透,只有面板自身接收事件)。
      ctx.effect(() => slots.inject('shell.overlay', () => slots.register(
        { name: 'shell.overlay', id: 'ds-web-panel', order: 10, label: 'DeepSeek 网页版' },
        () => {
          const isOpen = useOpen()
          const info = useProxyInfo()
          if (!isOpen) return null
          const url = info ? info.url : null
          const detail = info ? info.detail : null
          return React.createElement('div', { className: 'dsw-web-panel' },
            React.createElement('div', { className: 'dsw-web-panel-head' },
              React.createElement('span', { className: 'dsw-web-panel-title' },
                React.createElement('span', { className: 'dsw-websw-badge-sm' }, 'DS'),
                ' DeepSeek 网页版'),
              React.createElement('a', {
                href: WEB_URL,
                target: '_blank',
                rel: 'noopener noreferrer',
                className: 'dsw-web-panel-link',
                title: '在新标签页打开',
              }, '新标签页 ↗'),
              React.createElement('button', {
                className: 'dsw-web-panel-close',
                onClick: () => setOpen(false),
                'aria-label': '关闭网页版面板',
              }, '✕'),
            ),
            url
              ? React.createElement('iframe', { className: 'dsw-web-panel-frame', src: url, title: 'DeepSeek 网页版' })
              : React.createElement('div', { className: 'dsw-web-panel-empty' },
                  React.createElement('p', null, detail ? '代理未就绪' : '代理启动中…'),
                  detail ? React.createElement('p', { className: 'dsw-web-panel-detail' }, String(detail)) : null,
                  React.createElement('a', {
                    href: WEB_URL,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'dsw-web-panel-link',
                  }, '或直接在新标签页打开')),
          )
        },
      )), 'dsh-web-split: panel')
    }

    exports.apply = apply
    return module.exports
  },
})

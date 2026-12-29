// P0 test-only browser half: a session-following right-sidebar permissions
// panel, a pending approval card with revision-checked decisions, and a
// conversation view that shows the same per-session approval audit.
window.__ModuleLoader__.load({
  id: '@p0/guard-panel',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useState } = React
    const PANEL_ID = '@p0/guard-panel/panel'
    const KIND = 'p0-guard'

    const adminHeaders = () => {
      const nonce = globalThis.__P0_GUARD_ADMIN__
      return typeof nonce === 'string' && nonce.length > 0 ? { 'x-p0-guard-admin': nonce } : {}
    }
    const stateUrl = sessionId => `/api/p0-guard/state?sessionId=${encodeURIComponent(String(sessionId))}`
    const fetchState = sessionId => fetch(stateUrl(sessionId), { headers: adminHeaders() })
      .then(async response => {
        const body = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
        return body
      })

    function useGuardState(sessionId, intervalMs) {
      const [state, setState] = useState(null)
      const [loadError, setLoadError] = useState('')
      const [reloadKey, setReloadKey] = useState(0)
      const reload = useCallback(() => setReloadKey(value => value + 1), [])
      useEffect(() => {
        let alive = true
        const load = async () => {
          try {
            const next = await fetchState(sessionId)
            if (alive) { setState(next); setLoadError('') }
          } catch (cause) {
            if (alive) setLoadError(String(cause?.message ?? cause))
          }
        }
        void load()
        const timer = setInterval(load, intervalMs)
        return () => { alive = false; clearInterval(timer) }
      }, [sessionId, intervalMs, reloadKey])
      return { state, error: loadError, reload }
    }

    const box = { padding: '12px', fontSize: '13px', lineHeight: '20px' }
    const row = { marginBottom: '6px' }
    const card = { border: '1px solid #d0d5dd', borderRadius: '8px', padding: '8px', marginTop: '8px' }
    const button = { marginRight: '6px', padding: '2px 8px' }

    function GuardPanel(props) {
      const sessionId = props.sessionId
      const { state, error, reload } = useGuardState(sessionId, 400)
      const [busy, setBusy] = useState({})
      const [actionError, setActionError] = useState('')
      const decide = async (request, decision) => {
        if (busy[request.id]) return
        setBusy(values => ({ ...values, [request.id]: true }))
        try {
          const response = await fetch('/api/p0-guard/decide', {
            method: 'POST',
            headers: { ...adminHeaders(), 'content-type': 'application/json' },
            body: JSON.stringify({
              sessionId, requestId: request.id,
              expectedRevision: request.revision, decision, reason: 'panel',
            }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok) setActionError(body.error ?? `HTTP ${response.status}`)
          else setActionError('')
          reload()
        } catch (cause) {
          setActionError(String(cause?.message ?? cause))
        } finally {
          setBusy(values => { const next = { ...values }; delete next[request.id]; return next })
        }
      }
      const pending = state?.pending ?? []
      const history = state?.history ?? []
      return h('div', { 'data-p0-guard-panel': '', 'data-p0-guard-session': String(sessionId), style: box },
        h('div', { 'data-p0-guard-field': 'session', style: row }, `Session: ${String(sessionId)}`),
        h('div', { 'data-p0-guard-field': 'preset', style: row }, `Preset: ${state?.preset ?? 'unknown'}`),
        h('div', { 'data-p0-guard-field': 'managed', style: row }, `Managed: ${state?.managed === true ? 'yes' : 'no'}`),
        h('div', { 'data-p0-guard-field': 'revision', style: row }, `Config revision: ${state?.configRevision ?? '?'}`),
        h('div', { 'data-p0-guard-field': 'permission', style: row }, `Permission: ${state?.permission ?? '?'} / sandbox ${state?.sandbox ?? '?'} / approval ${state?.approval ?? '?'}`),
        h('div', { 'data-p0-guard-field': 'tools', style: row }, `Tools: ${(state?.tools ?? []).join(', ')}`),
        h('div', { 'data-p0-guard-admin': typeof globalThis.__P0_GUARD_ADMIN__ === 'string' ? 'present' : 'absent', style: row }, 'Admin capability: ' + (typeof globalThis.__P0_GUARD_ADMIN__ === 'string' ? 'present' : 'absent')),
        h('input', {
          'data-p0-guard-note': '',
          type: 'text', placeholder: 'Note while waiting', defaultValue: '',
          style: { width: '100%', boxSizing: 'border-box', marginBottom: '8px' },
        }),
        (actionError !== '' || error !== '') ? h('div', { 'data-p0-guard-error': '', style: { color: '#b42318', ...row } }, `Error: ${actionError || error}`) : null,
        h('div', { 'data-p0-guard-pending': String(pending.length), 'data-p0-guard-field': 'pending', style: row }, `Pending approvals: ${pending.length}`),
        ...pending.map(request => h('div', {
          key: request.id, 'data-p0-guard-request': request.id,
          'data-p0-guard-stale': request.stale ? 'true' : 'false', style: card,
        },
          h('div', null, `${request.operation || 'operation'} · revision ${request.revision}${request.stale ? ' · STALE' : ''}`),
          h('button', {
            'data-p0-guard-allow': request.id, style: button,
            disabled: busy[request.id] === true, onClick: () => decide(request, 'allow'),
          }, 'Allow once'),
          h('button', {
            'data-p0-guard-deny': request.id, style: button,
            disabled: busy[request.id] === true, onClick: () => decide(request, 'deny'),
          }, 'Deny'),
        )),
        h('div', { 'data-p0-guard-history': String(history.length), 'data-p0-guard-field': 'history', style: row }, `Approval history: ${history.length}`),
        ...history.map(entry => h('div', { key: entry.requestId + ':' + entry.decidedAt, style: row },
          `${entry.outcome} · ${entry.operation ?? ''} · ${entry.reason ?? ''} · revision ${entry.revision}`)),
      )
    }

    function AuditView(props) {
      const sessionId = props.sessionId
      const { state, error } = useGuardState(sessionId, 800)
      const history = state?.history ?? []
      return h('div', { 'data-p0-guard-audit': '', 'data-p0-guard-audit-session': String(sessionId), style: box },
        h('div', { style: row }, `Approval audit for ${String(sessionId)}`),
        error !== '' ? h('div', { style: { color: '#b42318', ...row } }, `Error: ${error}`) : null,
        history.length === 0 ? h('div', { style: row }, 'No recorded decisions yet.') : null,
        ...history.map(entry => h('div', {
          key: entry.requestId + ':' + entry.decidedAt, 'data-p0-guard-audit-entry': entry.requestId,
          style: card,
        },
          h('div', null, `${entry.outcome} · revision ${entry.revision}`),
          h('div', null, `operation: ${entry.operation ?? '(unknown)'}`),
          h('div', null, `reason: ${entry.reason ?? ''}`),
        )),
      )
    }

    return {
      inject: ['slots', 'sidebarRightTabs'],
      apply(ctx) {
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: PANEL_ID, kind: KIND, title: () => 'Guard',
          guide: [{ id: 'p0-guard', order: 40, title: () => 'Guard', description: () => 'Session permissions and approvals' }],
        }), 'p0 guard: sidebar tab type')
        ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab', key: PANEL_ID,
        }, GuardPanel))
        ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title', key: PANEL_ID,
        }, () => h('span', null, 'Guard')))
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view', id: 'guard-audit', order: 20, label: () => 'Guard Audit',
        }, AuditView))
      },
    }
  },
})

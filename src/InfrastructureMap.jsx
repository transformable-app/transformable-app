import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCw, RotateCcw, Search, ZoomIn, ZoomOut, LocateFixed, Server, Box, Layers3, Archive, Flame, X, ArrowRight, MessageSquare } from 'lucide-react';
import { hierarchyTargets, nodeRadius, stepLayout } from './infrastructurePhysics.js';
import { connectInfrastructure } from './infrastructureGraph.js';
import { arrangeNodes, DEFAULT_HIDDEN_TYPES, filterVisibleNodes, fitViewport, focusViewport, layoutStorageKey, MIN_MAP_SCALE, moveLayoutNode, readMapLayout, writeMapLayout, clearMapLayout } from './infrastructureLayout.js';
import { camera3dStorageKey, defaultCamera3d, project3d, pick3d, readCamera3d, writeCamera3d, clearCamera3d, MIN_CAMERA3D_SCALE, sphericalCoordinates } from './infrastructure3d.js';

const colors = { account: '#ff771f', server: '#63b3ed', app: '#77bd8b', container: '#c4a7e7', image: '#e5bd62' };
const icons = { account: Flame, server: Server, app: Box, container: Box, image: Archive };
const title = value => value.replaceAll('_', ' ').replace(/\b\w/g, c => c.toUpperCase());
const displayValue = value => value == null || value === '' ? 'Not reported' : typeof value === 'object' ? JSON.stringify(value) : String(value).replaceAll('_', ' ');

export function InfrastructureMap({ request, companyName, signedIn, accountKey, onOpenServerChat, serverStatus }) {
  const serverIconStyle = node => node?.type === 'server' && node.server_id != null && serverStatus?.(node.server_id) === 'connected' ? { color: 'var(--success)' } : undefined;
  const storageKey = layoutStorageKey(accountKey);
  const cameraKey=camera3dStorageKey(accountKey), camera=useRef(defaultCamera3d()), saved2d=useRef(null), [is3d,setIs3d]=useState(false);
  const [storedLayout] = useState(() => readMapLayout(localStorage, storageKey));
  const savedLayout = useRef(storedLayout), saveTimer = useRef(null);
  const canvasRef = useRef(null), nodeElements = useRef(new Map());
  const layout = useRef({ scale: 1, x: 0, y: 0, nodes: [], alpha: 1, centered: false });
  const gesture = useRef(null), hover = useRef(null), suppressClick = useRef(false);
  const [graph, setGraph] = useState(null), [error, setError] = useState(''), [loading, setLoading] = useState(false);
  const [query, setQuery] = useState(''), [selected, setSelected] = useState(null), [hiddenTypes, setHiddenTypes] = useState(() => new Set(DEFAULT_HIDDEN_TYPES));
  const loadVersion = useRef(0);
  function persistLayout() {
    const p = layout.current, canvas = canvasRef.current;
    const width = canvas?.clientWidth || p.width, height = canvas?.clientHeight || p.height;
    if (!p.centered || !p.nodes.length || !width || !height) return;
    savedLayout.current = {
      positions: Object.fromEntries(p.nodes.map(n => [n.id, { x: n.x, y: n.y }])),
      viewport: { x: p.x - width / 2, y: p.y - height / 2, scale: p.scale }
    };
    writeMapLayout(localStorage, storageKey, savedLayout.current);
  }
  function scheduleSave() {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(persistLayout, 250);
  }
  useEffect(() => {
    window.addEventListener('pagehide', persistLayout);
    return () => { window.removeEventListener('pagehide', persistLayout); clearTimeout(saveTimer.current); persistLayout(); };
  }, [storageKey]);
  async function load() {
    const version = ++loadVersion.current;
    setLoading(true); setError('');
    try { const result = await request('topology'); if (version === loadVersion.current) setGraph(connectInfrastructure(result)); }
    catch (e) { if (version === loadVersion.current) setError(e.message); }
    finally { if (version === loadVersion.current) setLoading(false); }
  }
  useEffect(() => {
    if (signedIn) load(); else setGraph(null);
    return () => { loadVersion.current++; };
  }, [signedIn]);
  const mapNodes = useMemo(() => graph?.nodes || [], [graph]);
  const hierarchy = useMemo(() => hierarchyTargets(mapNodes), [mapNodes]);
  const positions3d = useMemo(()=>sphericalCoordinates(arrangeNodes(mapNodes, layout.current.nodes, savedLayout.current.positions)),[mapNodes,graph]);
  const visible = useMemo(() => filterVisibleNodes(mapNodes, query, hiddenTypes), [mapNodes, query, hiddenTypes]);
  const byId = useMemo(() => new Map(mapNodes.map(n => [n.id, n])), [mapNodes]);
  const relationships = useMemo(() => (graph?.edges || []).filter(e => e.source === selected || e.target === selected)
    .map(e => ({ edge: e, node: byId.get(e.source === selected ? e.target : e.source) })).filter(item => item.node), [graph, selected, byId]);
  const selectedNode = byId.get(selected);
  const selectedId = useRef(null);
  selectedId.current = selected;
  const SelectedIcon = icons[selectedNode?.type] || Layers3;
  const coverage = graph?.coverage;
  const serverCoverage = coverage?.servers?.find(item => String(item.server_id) === String(selectedNode?.server_id));
  const visibleIds = useRef(new Set());
  visibleIds.current = new Set(visible.map(n => n.id));
  useEffect(() => {
    const p = layout.current;
    p.nodes = arrangeNodes(mapNodes, p.nodes, savedLayout.current.positions);
    if (p.nodes.some(n => !n.fixed)) p.alpha = 1;
    else p.alpha = 0;
    hover.current = null;
  }, [mapNodes]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d'), p = layout.current;
    let frame, last = 0, previousSize = null;
    const resizeObserver = new ResizeObserver(entries => {
      const rect = entries[0]?.contentRect;
      if (!rect?.width || !rect?.height) return;
      if (previousSize && (rect.width !== previousSize.width || rect.height !== previousSize.height)) {
        const visibleNodes = p.nodes.filter(node => visibleIds.current.has(node.id));
        Object.assign(p, focusViewport(visibleNodes.length ? visibleNodes : p.nodes, selectedId.current, rect.width, rect.height));
        scheduleSave();
      }
      previousSize = { width: rect.width, height: rect.height };
    });
    resizeObserver.observe(canvas);
    const draw = now => {
      frame = requestAnimationFrame(draw);
      if (now - last < 1000 / 60) return;
      last = now;
      const { width, height } = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      p.width = canvas.clientWidth; p.height = canvas.clientHeight;
      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) { canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr); }
      if (!p.centered && width && height && p.nodes.length) {
        const view = savedLayout.current.viewport;
        Object.assign(p, view ? { x: width / 2 + view.x, y: height / 2 + view.y, scale: view.scale }
          : fitViewport(p.nodes.filter(node => visibleIds.current.has(node.id)), width, height));
        p.centered = true;
      }
      const nodes = p.nodes, positions = new Map(nodes.map(n => [n.id, n]));
      const links = (graph?.edges || []).filter(e => positions.has(e.source) && positions.has(e.target));
      const edges = links.filter(e => visibleIds.current.has(e.source) && visibleIds.current.has(e.target));
      if (!is3d && (p.alpha > .002 || gesture.current?.node)) {
        stepLayout(nodes, links.map(e => [positions.get(e.source), positions.get(e.target)]), gesture.current?.node?.id, p.alpha, hierarchy);
        p.alpha *= .992;
        if (p.alpha <= .002 && !gesture.current?.node) {
          p.alpha = 0;
          for (const node of nodes) { node.fixed = true; node.vx = node.vy = 0; }
          scheduleSave();
        }
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, width, height);
      const active = hover.current;
      const related = new Set(active ? [active] : []);
      for (const e of edges) if (e.source === active || e.target === active) { related.add(e.source); related.add(e.target); }
      const nodes3d=nodes.map(n=>({...n,position3d:positions3d.get(n.id)}));
      const projected=new Map(nodes.map((n,i)=>[n.id,is3d?project3d(nodes3d[i],camera.current,width,height):{x:p.x+n.x*p.scale,y:p.y+n.y*p.scale,scale:p.scale,depth:0,visible:true}]));
      ctx.save(); if(!is3d){ctx.translate(p.x,p.y);ctx.scale(p.scale,p.scale);}
      // Draw highlighted edges last so orange relationships remain visible.
      for (const highlighted of [false, true]) for (const e of edges) {
        const hit = e.source === active || e.target === active;
        if (hit !== highlighted) continue;
        const a = positions.get(e.source), b = positions.get(e.target);
        const pa=projected.get(a.id),pb=projected.get(b.id); if(!pa.visible||!pb.visible)continue;
        ctx.beginPath(); ctx.moveTo(is3d?pa.x:a.x, is3d?pa.y:a.y); ctx.lineTo(is3d?pb.x:b.x, is3d?pb.y:b.y);
        ctx.strokeStyle = hit ? '#ff771f' : active ? 'rgba(145,137,127,.12)' : 'rgba(145,137,127,.36)';
        ctx.lineWidth = (hit ? 2.5 : 1) / (is3d?camera.current.scale:p.scale); ctx.stroke();
      }
      ctx.restore();
      for (const n of nodes) {
        const element = nodeElements.current.get(n.id);
        if (!element) continue;
        const q=projected.get(n.id);element.style.display=q.visible?'':'none';element.style.zIndex=is3d?String(Math.round(q.depth+10000)):'';
        element.style.transform = `translate(${q.x}px, ${q.y}px) translate(-50%, -50%) scale(${q.scale})`;
        element.style.opacity = active && !related.has(n.id) ? '.3' : '1';
        element.classList.toggle('related', Boolean(active && related.has(n.id)));
      }
    };
    frame = requestAnimationFrame(draw);
    return () => { cancelAnimationFrame(frame); resizeObserver.disconnect(); };
  }, [graph, visible, hierarchy, is3d, positions3d]);
  // Measure after the drawer opens so its width is excluded from the focused view.
  useEffect(() => { if (selected) focusNode(selected); }, [selected, visible]);
  function focusNode(id) {
    const p = layout.current, canvas = canvasRef.current;
    if (!canvas) return;
    if(is3d){const n=p.nodes.find(n=>n.id===id),xyz=n&&positions3d.get(n.id);if(n)camera.current.target={x:xyz?.x??n.x,y:xyz?.y??n.y,z:xyz?.z??camera.current.target.z};}else Object.assign(p, focusViewport(p.nodes.filter(node => visibleIds.current.has(node.id)), id, canvas.clientWidth, canvas.clientHeight));
    scheduleSave();
  }
  function selectNode(node) {
    setSelected(node?.id || null);
    if (node) focusNode(node.id);
  }
  function point(event) {
    const rect = canvasRef.current.getBoundingClientRect(), p = layout.current;
    return is3d?{x:event.clientX-rect.left,y:event.clientY-rect.top}:{x:(event.clientX-rect.left-p.x)/p.scale,y:(event.clientY-rect.top-p.y)/p.scale};
  }
  function hit(event) { const pos = point(event); if(is3d){const r=canvasRef.current.getBoundingClientRect();return pick3d(layout.current.nodes.filter(n=>visibleIds.current.has(n.id)).map(n=>({...n,position3d:positions3d.get(n.id)})),camera.current,r.width,r.height,pos.x,pos.y);}return [...layout.current.nodes].reverse().find(n => visibleIds.current.has(n.id) && Math.hypot(n.x - pos.x, n.y - pos.y) <= nodeRadius(n) + 4); }
  function zoom(factor) { if(is3d){camera.current.scale=Math.min(3,Math.max(MIN_CAMERA3D_SCALE,camera.current.scale*factor));writeCamera3d(localStorage,cameraKey,camera.current);return;} layout.current.scale = Math.min(3, Math.max(MIN_MAP_SCALE, layout.current.scale * factor)); scheduleSave(); }
  function center() {
    const p = layout.current, canvas = canvasRef.current;
    if(is3d)camera.current=readCamera3d(localStorage,cameraKey)||defaultCamera3d();else Object.assign(p, fitViewport(p.nodes.filter(node => visibleIds.current.has(node.id)), canvas.clientWidth, canvas.clientHeight));
    scheduleSave();
  }
  function resetLayout() {
    clearTimeout(saveTimer.current);
    clearMapLayout(localStorage, storageKey);
    savedLayout.current = { positions: {}, viewport: null };
    layout.current.nodes = arrangeNodes(mapNodes);
    layout.current.alpha = 1;
    center();
  }
  function pointerDown(event) {
    if (event.button !== 0) return;
    const node = is3d?null:hit(event), pos = point(event);
    gesture.current = { node, mode:is3d?(event.shiftKey?'pan':'orbit'):null, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, offsetX: node ? node.x - pos.x : 0, offsetY: node ? node.y - pos.y : 0, moved: false };
    suppressClick.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function pointerMove(event) {
    const g = gesture.current, p = layout.current;
    if (g && g.pointerId === event.pointerId) {
      if (Math.hypot(event.clientX - g.startX, event.clientY - g.startY) > 4) g.moved = true;
      if (g.moved) {
        if(is3d){if(g.mode==='orbit'){camera.current.yaw-=(event.clientX-g.x)*.008;camera.current.pitch=Math.max(-1.35,Math.min(1.35,camera.current.pitch+(event.clientY-g.y)*.008));}else{camera.current.target.x-=(event.clientX-g.x)/camera.current.scale;camera.current.target.y-=(event.clientY-g.y)/camera.current.scale;}writeCamera3d(localStorage,cameraKey,camera.current);}
        else if (g.node) { const pos = point(event); moveLayoutNode(p.nodes, g.node, pos.x + g.offsetX, pos.y + g.offsetY); p.alpha = 1; }
        else { p.x += event.clientX - g.x; p.y += event.clientY - g.y; }
      }
      g.x = event.clientX; g.y = event.clientY;
      event.currentTarget.style.cursor = 'grabbing';
    } else {
      const node = hit(event); hover.current = node?.id || null;
      event.currentTarget.style.cursor = node ? 'pointer' : 'grab';
    }
  }
  function pointerUp(event) {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    suppressClick.current = g.moved;
    if (g.node && g.moved) g.node.fixed = true;
    gesture.current = null;
    if (g.moved) scheduleSave();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    event.currentTarget.style.cursor = hit(event) ? 'pointer' : 'grab';
  }
  function openNodeChat(node) { if (node?.server_id != null) onOpenServerChat(String(node.server_id)); }
  function toggleType(type) {
    setHiddenTypes(current => {
      const next = new Set(current);
      if (next.has(type)) next.delete(type); else next.add(type);
      return next;
    });
    const hiddenNode = layout.current.nodes.find(node => node.type === type);
    if (hiddenNode && hover.current === hiddenNode.id) hover.current = null;
    if (selectedNode?.type === type) setSelected(null);
  }
  function selectRelationship(node) {
    setHiddenTypes(current => { const next = new Set(current); next.delete(node.type); return next; });
    selectNode(node);
  }
  return <section className="infra-map">
    <div className="infra-toolbar"><div><h1>Infrastructure map</h1><p>{companyName || 'Connected account'} · {graph?.nodes.length || 0} resources · {mapNodes.filter(n => n.type === 'app').length || 0} apps{coverage?.status ? ` · ${coverage.status} coverage` : ''}</p></div>
      <label className="infra-search"><Search size={15}/><input aria-label="Search infrastructure" placeholder="Search resources…" value={query} onChange={e => setQuery(e.target.value)}/></label>
      <button className="nav" onClick={load} disabled={loading || !signedIn}><RotateCw size={15}/>{loading ? 'Loading' : 'Refresh'}</button>
      <button className={'nav infra-3d-toggle'+(is3d?' active':'')} aria-pressed={is3d} onClick={()=>{if(!is3d){saved2d.current={x:layout.current.x,y:layout.current.y,scale:layout.current.scale};camera.current=readCamera3d(localStorage,cameraKey)||defaultCamera3d();setIs3d(true);}else{writeCamera3d(localStorage,cameraKey,camera.current);if(saved2d.current)Object.assign(layout.current,saved2d.current);setIs3d(false);}}}>3D</button>
      {is3d?<button className="nav" onClick={()=>{clearCamera3d(localStorage,cameraKey);camera.current=defaultCamera3d();}}><RotateCcw size={15}/>Reset camera</button>:<button className="nav" onClick={resetLayout} disabled={!graph}><RotateCcw size={15}/>Reset layout</button>}
      <button className="icon" title="Zoom out" onClick={() => zoom(.8)}><ZoomOut size={16}/></button><button className="icon" title="Zoom in" onClick={() => zoom(1.25)}><ZoomIn size={16}/></button><button className="icon" title="Center map" onClick={center}><LocateFixed size={16}/></button>
    </div>
    {error && <div className="infra-error" role="alert">{error}</div>}
    {graph?.site_inventory?.status === 'failed' && <div className="infra-error" role="status">Site details could not be loaded. Sites from known app records are shown; refresh to retry domain details.</div>}
    {graph?.site_inventory?.status === 'partial' && <div className="infra-error" role="status">Site inventory is incomplete. Some sites may be missing.</div>}
    <div className="infra-workspace"><div className="infra-stage">
      <canvas ref={canvasRef} aria-label="Infrastructure graph. Drag nodes to arrange, drag background to pan, double-click a server resource to open chat."
        onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} onLostPointerCapture={() => { const g = gesture.current; if (g?.moved) { if (g.node) g.node.fixed = true; scheduleSave(); } gesture.current = null; }}
        onPointerLeave={() => { if (!gesture.current) hover.current = null; }}
        onClick={e => { if (!suppressClick.current) selectNode(hit(e)); }}
        onDoubleClick={e => { if (!suppressClick.current) openNodeChat(hit(e)); }}
        onWheel={e => { zoom(e.deltaY < 0 ? 1.08 : .92); }}/>
      <div className="infra-nodes">{visible.map(n => { const Icon = icons[n.type] || Layers3; return <button key={n.id}
        ref={element => { if (element) nodeElements.current.set(n.id, element); else nodeElements.current.delete(n.id); }}
        className={'infra-node' + (selected === n.id ? ' selected' : '')} style={{ '--node-color': colors[n.type] || '#aaa', width: nodeRadius(n) * 2, height: nodeRadius(n) * 2 }}
        aria-label={`${n.type}: ${n.label}`} aria-pressed={selected === n.id}
        onFocus={() => { hover.current = n.id; }} onBlur={() => { hover.current = null; }}
        onKeyDown={e => { if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); openNodeChat(n); } }}
        onClick={() => selectNode(n)}><Icon style={serverIconStyle(n)} size={n.type === 'account' || n.type === 'server' ? 21 : 17}/><span>{n.label || n.type}</span></button>; })}</div>
      {!visible.length && <div className="infra-stage-empty">{!signedIn ? 'Connect transformable.app to map your account servers.' : loading ? 'Loading infrastructure…' : graph?.nodes.length ? 'No resources match the active filters. Re-enable a type below or change your search.' : 'No infrastructure available.'}</div>}
      <div className="infra-legend" role="group" aria-label="Toggle resource types">{Object.entries(colors).map(([type, color]) => { const Icon = icons[type], hidden = hiddenTypes.has(type); return <button key={type} type="button" className={'infra-legend-item' + (hidden ? ' is-hidden' : '')} aria-pressed={!hidden} onClick={() => toggleType(type)}><Icon size={13} style={{ color }}/>{title(type)}</button>; })}</div>
      <div className="infra-hint">{is3d?'Drag to rotate · Shift-drag to pan · Scroll to zoom':'Drag to arrange · Double-click to chat'}</div>
    </div>
    {selectedNode && <aside className="infra-detail" aria-label={`${selectedNode.label} details`} onKeyDown={e => { if (e.key === 'Escape') setSelected(null); }}>
      <div className="infra-detail-header"><span>Resource details</span><button className="icon" aria-label="Close resource details" onClick={() => setSelected(null)}><X size={17}/></button></div>
      <div className="infra-detail-body"><div className="infra-resource-icon" style={{ '--node-color': colors[selectedNode.type] }}><SelectedIcon size={25} style={serverIconStyle(selectedNode)}/></div><small>{title(selectedNode.type)}</small><h2>{selectedNode.label}</h2>
        {selectedNode.server_id != null && <button className="nav infra-chat-action" onClick={() => openNodeChat(selectedNode)}><MessageSquare size={16}/>Open server chat<ArrowRight size={15}/></button>}
        <section><h3>Properties</h3><dl>{Object.entries(selectedNode.attributes || {}).map(([key, value]) => <div key={key}><dt>{title(key)}</dt><dd>{displayValue(value)}</dd></div>)}{!Object.keys(selectedNode.attributes || {}).length && <p className="infra-muted">No additional properties reported.</p>}</dl></section>
        {serverCoverage && <section><h3>Inventory coverage</h3><dl>{['status', 'freshness', 'checked_at', 'inventory_status', 'container_count'].map(key => <div key={key}><dt>{title(key)}</dt><dd>{key === 'checked_at' && serverCoverage[key] ? new Date(serverCoverage[key]).toLocaleString() : displayValue(serverCoverage[key])}</dd></div>)}</dl></section>}
        <section><h3>Relationships <span>{relationships.length}</span></h3><div className="infra-relations">{relationships.map(({ edge, node }) => { const Icon = icons[node.type] || Layers3; return <button key={edge.id} onClick={() => selectRelationship(node)}><Icon size={17} style={serverIconStyle(node) || { color: colors[node.type] }}/><span><strong>{node.label}</strong><small>{title(edge.type)}</small></span><ArrowRight size={14}/></button>; })}{!relationships.length && <p className="infra-muted">No relationships reported.</p>}</div></section>
      </div>
    </aside>}
    </div>
  </section>;
}

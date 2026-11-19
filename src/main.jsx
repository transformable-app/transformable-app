import React, { useEffect, useId, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowDownToLine, ArrowRight, ArrowUp, ArrowUpFromLine, Box, Check, ChevronDown, Copy, FileCode2, FileText, Flame, Folder, HardDrive, KeyRound, LayoutDashboard, Layers3, ListX, MessageSquare, Plus, RotateCw, Search, Server, Settings, Square, Terminal as TerminalIcon, Trash2, TriangleAlert, X } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { ChatContent, CodeBlock, TerminalOutput } from './ChatContent.jsx';
import { ProcessMonitor } from './ProcessMonitor.jsx';
import { CredentialTransfer } from './CredentialTransfer.jsx';
import { ServerLogs } from './ServerLogs.jsx';
import { TerminalAction } from './TerminalAction.jsx';
import { commandReplay } from './chatRetry.js';
import { highlightTerminal } from './highlightTerminal.js';
import { terminalTheme } from './terminalTheme.js';
import '@xterm/xterm/css/xterm.css';
import '@fontsource/lato/400.css';
import '@fontsource/lato/700.css';
import './style.css';

const bridge = window.desktop;
const request = (action, payload) => bridge
  ? bridge.request(action, payload)
  : Promise.reject(new Error('Open the Electron app to use this feature.'));
const makeId = () => crypto.randomUUID();
const appName = 'transformable.app';
const terminalsPerPage = 4;
function groupTerminals(terminals, selectedId) {
  const page = Math.floor(Math.max(0, terminals.findIndex(item => item.terminalId === selectedId)) / terminalsPerPage);
  const pages = Array.from({ length: Math.ceil(terminals.length / terminalsPerPage) }, (_, index) =>
    terminals.slice(index * terminalsPerPage, (index + 1) * terminalsPerPage));
  return { page, pages, panes: pages[page] || [] };
}
const serverTabs = [['chat','Chat',MessageSquare],['terminal','Terminal',TerminalIcon],['processes','Processes',Activity],['files','Files',Folder],['logs','Logs',FileText],['updates','Updates',Layers3]];
const isLocalId = id => id.startsWith('local:');
const serverTabKey = (owner, id) => `serverTab:${JSON.stringify([isLocalId(id) ? '' : owner, id])}`;

function App() {
  const [accountServers, setAccountServers] = useState([]);
  const [local, setLocal] = useState({ servers: [], profiles: {} });
  const [owner, setOwner] = useState('');
  const [signedIn, setSignedIn] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [apiOrigin, setApiOrigin] = useState('');
  const [defaultOrigin, setDefaultOrigin] = useState('');
  const [modelSettings, setModelSettings] = useState({ baseUrl: '', defaultModelId: '', systemPrompt: '' });
  const [accountProfiles, setAccountProfiles] = useState({});
  const [runs, setRuns] = useState([]);
  const [chats, setChats] = useState([]);
  const [scripts, setScripts] = useState([]);
  const [scriptId, setScriptId] = useState('');
  const [fleetScriptId, setFleetScriptId] = useState('');
  const [scriptSourceLimit, setScriptSourceLimit] = useState(65536);
  const [scriptReviews, setScriptReviews] = useState([]);
  const [scriptRuns, setScriptRuns] = useState({});
  const [chatId, setChatId] = useState('');
  const [project, setProject] = useState('');
  const [view, setView] = useState('chat');
  const [logSelections, setLogSelections] = useState({});
  const [mountedLogsKey, setMountedLogsKey] = useState(null);
  const [filter, setFilter] = useState('');
  const [modal, setModal] = useState('');
  const [settingsServerId, setSettingsServerId] = useState('');
  const [error, setError] = useState('');
  const [home, setHome] = useState('/');
  const [busy, setBusy] = useState({});
  const [deltas, setDeltas] = useState({});
  const [sessions, setSessions] = useState([]);
  const [openingTerminals, setOpeningTerminals] = useState({});
  const terminalRequests = useRef(new Map());
  const activeTerminalServer = useRef('');
  const [selectedServerTerminals, setSelectedServerTerminals] = useState({});
  const [selectedFleetTerminal, setSelectedFleetTerminal] = useState(null);
  const [fleetRunId, setFleetRunId] = useState(null);
  const openedFleetRuns = useRef(new Set());
  const fleetReturnView = useRef('fleet');
  const [light, setLight] = useState(localStorage.theme === 'light');
  const [ready, setReady] = useState(false);
  const [dashboard, setDashboard] = useState(null);
  const [dashboardOpened, setDashboardOpened] = useState(false);
  const [dashboardRevision, setDashboardRevision] = useState(0);
  const brandName = signedIn && companyName ? companyName : appName;
  const brandSubtitle = brandName.toLowerCase() === appName ? 'formable.app' : appName;
  const servers = [...local.servers, ...accountServers];
  const profiles = { ...local.profiles, ...accountProfiles };
  const server = servers.find(item => item.id === project);
  const configured = Boolean(profiles[project] && profiles[project].inventoryAddress === server?.ip_address);
  const logSelectionKey = server ? JSON.stringify([server.local ? '' : owner, project, server.ip_address]) : null;
  const logsKey = server ? JSON.stringify([logSelectionKey, profiles[project]]) : null;
  const logSelection = logSelections[logSelectionKey];
  useEffect(() => {
    setMountedLogsKey(previous => view === 'logs' || previous === logsKey ? logsKey : null);
  }, [logsKey, view]);
  const settingsServer = servers.find(item => item.id === settingsServerId);
  const thread = chats.find(item => item.id === chatId);
  const script = scripts.find(item => item.id === scriptId);
  const fleetScript = scripts.find(item => item.id === fleetScriptId)
    || scripts.find(item => item.name === 'system-update-check.sh' && item.kind === 'saved')
    || scripts.find(item => item.kind === 'saved');
  const serverTerminals = sessions.filter(item => item.serverId === project);
  const selectedServerTerminal = serverTerminals.find(item => item.terminalId === selectedServerTerminals[project])
    || serverTerminals.at(-1);
  const fleetTerminals = fleetRunId ? sessions.filter(run => run.runId === fleetRunId) : [];
  const inFleetTerminal = view === 'fleet-terminal';
  const inServerTerminal = view === 'terminal' && Boolean(server);
  const autoConnectServer = inServerTerminal && configured ? project : '';
  const hasServerTerminals = serverTerminals.length > 0;
  const selectedTerminal = inFleetTerminal ? selectedFleetTerminal : selectedServerTerminal?.terminalId;
  const displayedTerminals = inFleetTerminal ? fleetTerminals : inServerTerminal ? serverTerminals : [];
  const terminalGroup = groupTerminals(displayedTerminals, selectedTerminal);
  function selectServerTerminal(serverId, terminalId) {
    setSelectedServerTerminals(old => ({ ...old, [serverId]: terminalId }));
  }
  function selectTerminal(terminalId) {
    if (inFleetTerminal) setSelectedFleetTerminal(terminalId);
    else selectServerTerminal(project, terminalId);
  }
  function openRunTerminal({ terminalId, serverId, chatId, runId }) {
    if (runId) {
      setSelectedFleetTerminal(terminalId);
      setFleetRunId(runId);
      setView('fleet-terminal');
      return;
    }
    selectServerTerminal(serverId, terminalId);
    setChatId(chatId || '');
    setProject(serverId);
    setView('terminal');
  }
  function renderRunTerminal(runId, serverId) {
    const session = sessions.find(run => run.runId === runId && run.serverId === serverId);
    return session && <button type="button" className="nav run-terminal-link" onClick={() => openRunTerminal(session)}>
      <TerminalIcon size={15}/> Open terminal for {session.title}
    </button>;
  }
  const inScripts = view === 'scripts' || view === 'new-script';
  const inDashboard = view === 'dashboard';
  const inServer = server && view !== 'fleet' && !inFleetTerminal && !inScripts && !inDashboard;
  const visibleChats = chats.filter(chat => !chat.project || chat.owner === (isLocalId(chat.project) ? '' : owner));
  const generalChats = visibleChats.filter(chat => !chat.project
    || (isLocalId(chat.project) && !local.profiles[chat.project]));
  const showError = error => setError(error.message || String(error));
  useEffect(() => {
    if (!bridge) return;
    request('initialize').then(result => {
      setHome(result.home);
      setChats(result.chats);
      setLocal(result.local);
      applyAccountInventory(result.account);
      setSignedIn(result.signedIn);
      setCompanyName(result.companyName);
      if (result.loginNotice) setError(result.loginNotice);
      setRuns(result.runs);
      setScripts(result.scripts);
      setScriptSourceLimit(result.scriptSourceLimit);
      setApiOrigin(result.apiOrigin);
      setDefaultOrigin(result.defaultOrigin);
      setModelSettings(result.modelSettings);
      setDashboard(result.dashboard);
      setReady(true);
    }).catch(showError);
    return bridge.subscribe(event => {
      if (event.type === 'accountInventory') applyAccountInventory(event);
      if (event.type === 'runs') setRuns(event.runs);
      if (event.type === 'scripts') setScripts(event.scripts);
      if (event.type === 'scriptReview') setScriptReviews(old => [...old, event]);
      if (event.type === 'scriptReviewClosed') setScriptReviews(old => old.filter(review => review.id !== event.id));
      if (event.type === 'scriptTerminal') {
        setSessions(old => [...old, event]);
        if (!event.runId || !openedFleetRuns.current.has(event.runId)) {
          if (event.runId) openedFleetRuns.current.add(event.runId);
          openRunTerminal(event);
        }
      }
      if (event.type === 'scriptRunRow') setScriptRuns(old => {
        const run = old[event.runId];
        if (!run) return old;
        return { ...old, [event.runId]: { ...run, rows: run.rows.map(row =>
          row.id === event.serverId ? { ...row, status: event.status, output: event.output } : row) } };
      });
      if (event.type === 'chatDelta') setDeltas(old => ({...old, [event.id]: event.text}));
      if (event.type === 'chatProposal') setChats(old => old.map(chat => {
        if (chat.id !== event.id) return chat;
        const index = chat.messages.findLastIndex(message => message.role === 'user');
        return { ...chat, messages: chat.messages.map((message, i) => i === index
          ? { ...message, replay: event.replay } : message) };
      }));
    });
  }, []);
  useEffect(() => {
    if (ready) request('chats', { chats }).catch(showError);
  }, [chats, ready]);
  useEffect(() => {
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    localStorage.theme = light ? 'light' : 'dark';
  }, [light]);
  useEffect(() => {
    if (!inFleetTerminal) fleetReturnView.current = view;
  }, [inFleetTerminal, view]);
  useEffect(() => {
    if (project && !server) {
      setProject('');
      setChatId('');
      setView('chat');
    }
  }, [project, server]);
  useEffect(() => {
    if (activeTerminalServer.current === autoConnectServer) return;
    activeTerminalServer.current = autoConnectServer;
    if (autoConnectServer && !hasServerTerminals) startServerTerminal(autoConnectServer);
  }, [autoConnectServer, hasServerTerminals]);

  function select(id, nextChat = '') {
    setProject(id);
    if (nextChat || !id) {
      openTab('chat', id);
    } else {
      const savedTab = localStorage.getItem(serverTabKey(owner, id));
      setView(serverTabs.some(([value]) => value === savedTab) ? savedTab : 'chat');
    }
    setChatId(nextChat || (id ? visibleChats.find(chat => chat.project === id) : generalChats[0])?.id || '');
  }
  function openTab(tab, id = project) {
    setView(tab);
    if (id) localStorage.setItem(serverTabKey(owner, id), tab);
  }
  function newChat(id = '', model = '') {
    const chat = { id: makeId(), project: id, owner: isLocalId(id) ? '' : owner, title: 'New chat', messages: [], model };
    setChats(old => [chat, ...old]);
    setProject(id); setChatId(chat.id); openTab('chat', id);
    return chat;
  }
  function chooseModel(model, id = thread?.id) {
    setChats(old => old.map(item => item.id === id ? { ...item, model } : item));
  }
  function newTerminalChat(session) {
    const chat = { id: makeId(), project: session.serverId, owner: isLocalId(session.serverId) ? '' : owner,
      title: 'New chat', messages: [], model: '' };
    setChats(old => [chat, ...old]);
    setSessions(old => old.map(item => item.terminalId === session.terminalId ? { ...item, terminalChatId: chat.id } : item));
  }
  function removeChat(chat, siblings) {
    if (busy[chat.id] || !window.confirm(`Delete “${chat.title}” and its messages?`)) return;
    setChats(old => old.filter(item => item.id !== chat.id));
    setChatId(current => current === chat.id ? siblings.find(item => item.id !== chat.id)?.id || '' : current);
    setSessions(old => old.map(session => ({ ...session,
      chatId: session.chatId === chat.id ? '' : session.chatId,
      terminalChatId: session.terminalChatId === chat.id ? '' : session.terminalChatId })));
  }
  async function send(message, model, targetChat = thread, replay) {
    const chat = targetChat || newChat(project, model);
    if (busy[chat.id]) return;
    const messages = [...chat.messages, { role: 'user', content: message }];
    setChats(old => old.map(item => item.id === chat.id
      ? { ...item, messages, title: chat.messages.length ? chat.title : message.slice(0, 42) } : item));
    setBusy(old => ({ ...old, [chat.id]: true }));
    try {
      const reply = await request('chat', { id: chat.id, serverId: chat.project, messages, model: chat.model, replay });
      setChats(old => old.map(item => item.id === chat.id
        ? { ...item, messages: [...item.messages, { ...reply, role: 'assistant' }] } : item));
    } catch (error) { showError(error); }
    finally {
      setBusy(old => ({ ...old, [chat.id]: false }));
      setDeltas(old => ({ ...old, [chat.id]: '' }));
    }
  }
  async function login(form) {
    const result = await request('login', form);
    if (owner && owner !== result.account.owner) {
      if (project && !isLocalId(project)) select('');
      setScriptRuns(old => Object.fromEntries(Object.entries(old).flatMap(([id, run]) => {
        const rows = run.rows.filter(row => isLocalId(row.id));
        return rows.length ? [[id, { ...run, rows }]] : [];
      })));
      setScriptId('');
      setFleetScriptId('');
    }
    applyAccountInventory(result.account);
    setSignedIn(true);
    setCompanyName(result.companyName);
    setApiOrigin(result.apiOrigin);
    setScripts(result.scripts);
    setRuns(result.runs);
    setDashboardRevision(revision => revision + 1);
    const notices = [result.loginNotice];
    if (result.dashboardSignedIn === false) notices.push('Open Dashboard to finish signing in to the website.');
    if (!result.account.backupSaved) notices.push('Could not save the Transformable server list on this device.');
    setError(notices.filter(Boolean).join(' '));
  }
  function applyAccountInventory({ owner, servers, profiles, invalidated = [], backupSaved = true }) {
    setOwner(owner || '');
    setAccountServers(servers);
    setAccountProfiles(profiles);
    if (invalidated.length) forgetSessions(id => invalidated.includes(id));
    if (!backupSaved) setError('Could not save the Transformable server list on this device.');
  }
  function forgetSessions(matches) {
    for (const id of terminalRequests.current.keys()) {
      if (matches(id)) terminalRequests.current.delete(id);
    }
    const keep = items => Object.fromEntries(Object.entries(items).filter(([id]) => !matches(id)));
    setOpeningTerminals(keep);
    setSelectedServerTerminals(keep);
    setSessions(old => old.filter(item => !matches(item.serverId)));
  }
  async function startServerTerminal(serverId) {
    if (terminalRequests.current.has(serverId)) return;
    const pending = request('terminalStart', { id: serverId });
    terminalRequests.current.set(serverId, pending);
    setOpeningTerminals(old => ({ ...old, [serverId]: true }));
    try {
      const terminalId = await pending;
      if (terminalRequests.current.get(serverId) !== pending) {
        await request('terminalClose', { terminalId });
        return;
      }
      setSessions(old => {
        const number = old.reduce((max, item) => item.serverId === serverId ? Math.max(max, item.number || 0) : max, 0) + 1;
        return [...old, { terminalId, serverId, number }];
      });
      selectServerTerminal(serverId, terminalId);
    } catch (error) {
      if (terminalRequests.current.get(serverId) === pending) showError(error);
    } finally {
      if (terminalRequests.current.get(serverId) === pending) {
        terminalRequests.current.delete(serverId);
        setOpeningTerminals(old => ({ ...old, [serverId]: false }));
      }
    }
  }
  function closeTerminal(item) {
    const { terminalId } = item;
    if (terminalId === selectedTerminal) {
      const index = displayedTerminals.indexOf(item);
      selectTerminal((displayedTerminals[index + 1] || displayedTerminals[index - 1])?.terminalId);
    }
    request('terminalClose', { terminalId }).catch(showError);
    setSessions(old => old.filter(item => item.terminalId !== terminalId));
  }
  async function disconnect(reconnect) {
    await request('disconnect');
    setSignedIn(false);
    setCompanyName('');
    setDashboardOpened(false);
    if (inDashboard) select('');
    setModal(reconnect ? 'login' : '');
  }
  async function saveLocal(values) {
    const previous = modal === 'edit-local' ? settingsServer : undefined;
    const result = await request('saveLocalServer', { id: previous?.id, ...values });
    setLocal(result.local);
    if (previous) {
      const before = local.profiles[previous.id];
      const after = result.local.profiles[previous.id];
      if (['host', 'user', 'port'].some(key => before[key] !== after[key])) forgetSessions(id => id === previous.id);
    } else {
      select(result.id);
    }
  }
  async function removeLocal() {
    const inventory = await request('removeLocalServer', { id: settingsServerId });
    localStorage.removeItem(serverTabKey(owner, settingsServerId));
    forgetSessions(id => id === settingsServerId);
    if (project === settingsServerId) select('', chatId);
    setModal('');
    setLocal(inventory);
  }
  function openConnectionSettings() {
    setSettingsServerId(server.id);
    setModal(server.local ? 'edit-local' : 'ssh');
  }
  const loginAction = () => setModal('login');
  const addLocal = () => setModal('add-local');
  const scriptRunner = (item, fleet = false) => <ScriptRunner key={owner} script={item} servers={servers} profiles={profiles} fleet={fleet}
    addLocal={addLocal} runs={scriptRuns} setRuns={setScriptRuns}
    updateRuns={runs} renderRunTerminal={renderRunTerminal}/>;
  function renderChats(items, serverId = '') {
    return items.map(chat => <div key={chat.id} className={'chat-row ' + (serverId ? 'server-chat' : '')}>
      <button className={'thread general ' + (view === 'chat' && chatId === chat.id ? 'current' : '')}
        title={chat.title} onClick={() => select(serverId, chat.id)}>
        {!serverId && <MessageSquare size={14}/>}<span>{chat.title}</span>
      </button>
      <button type="button" className="icon sidebar-action" title={busy[chat.id] ? 'Wait for the reply to finish' : 'Delete chat'}
        aria-label={`Delete chat ${chat.title}`} disabled={!ready || busy[chat.id]}
        onClick={() => removeChat(chat, items)}><Trash2 size={14}/></button>
    </div>);
  }
  function renderServers(items) {
    return items.filter(item => item.title?.toLowerCase().includes(filter.toLowerCase())).map(item => <div key={item.id}>
      <div className={'project ' + (inServer && project === item.id ? 'selected' : '')}>
        <button onClick={() => select(item.id)}><Server size={15}/>{item.title}</button>
        <button title="New server chat" onClick={() => newChat(item.id)}><Plus size={14}/></button>
        {item.local && <button type="button" className="icon sidebar-action" title="Remove local server"
          aria-label={`Remove local server ${item.title}`} onClick={() => {
            setSettingsServerId(item.id);
            setModal('remove-local');
          }}><Trash2 size={14}/></button>}
      </div>
      {project === item.id && renderChats(visibleChats.filter(chat => chat.project === item.id), item.id)}
    </div>);
  }
  return <div className="shell">
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-icon"><Flame size={16} aria-hidden="true"/></span>
        <div className="brand-text">
          <strong title={brandName}>{brandName}</strong>
          <small>{brandSubtitle}</small>
        </div>
      </div>
      <button className="new" onClick={() => newChat()}><Plus size={17}/> New chat</button>
      {signedIn && <button className={'nav ' + (inDashboard ? 'selected' : '')} aria-current={inDashboard ? 'page' : undefined}
        disabled={!dashboard} onClick={() => { setDashboardOpened(true); setView('dashboard'); }}><LayoutDashboard size={17}/> Dashboard</button>}
      <button className={'nav ' + (view === 'fleet' ? 'selected' : '')} onClick={() => setView('fleet')}><Layers3 size={17}/> Fleet Scripts</button>
      <div className="side-label">SERVERS</div>
      {!!servers.length && <label className="search"><Search size={14}/><input aria-label="Find a server" placeholder="Find a server" value={filter} onChange={event => setFilter(event.target.value)}/></label>}
      <div className="projects">
        <div className="side-label server-group">LOCAL</div>
        {renderServers(local.servers)}
        <button type="button" className="connect" disabled={!ready} onClick={addLocal}><Plus size={16}/> Add local server</button>
        {owner && <>
          <div className="side-label server-group">{signedIn ? 'TRANSFORMABLE' : 'TRANSFORMABLE BACKUP'}
            {signedIn && <button className="icon" aria-label="Refresh servers"
              onClick={() => request('refresh').catch(showError)}>↻</button>}</div>
          {renderServers(accountServers)}
        </>}
        {!signedIn && <button className="connect" disabled={!ready} onClick={loginAction}><Server size={16}/> Connect {appName}</button>}
        {!!generalChats.length && <div className="side-label">GENERAL CHATS</div>}
        {renderChats(generalChats)}
        <section aria-labelledby="script-label">
          <h2 className="side-label" id="script-label">SCRIPTS</h2>
          <button className={'thread general ' + (view === 'new-script' ? 'current' : '')}
            onClick={() => setView('new-script')}><Plus size={15}/> New script</button>
          {scripts.map(item => <button key={item.id}
            className={'thread general script-link ' + (view === 'scripts' && scriptId === item.id ? 'current' : '')}
            aria-current={view === 'scripts' && scriptId === item.id ? 'true' : undefined}
            title={item.name + (item.kind === 'saved' ? ' · ' + item.id.slice(0, 8) : '')}
            onClick={() => { setScriptId(item.id); setView('scripts'); }}>
            <FileCode2 size={15}/><span>{item.name}</span>
          </button>)}
        </section>
      </div>
      <button className="nav footer" disabled={!ready} onClick={() => setModal('settings')}><Settings size={16}/> Settings</button>
    </aside>
    <main>
      <header className={inServer ? 'server-header' : undefined}>
        <div className="heading">{inDashboard ? <LayoutDashboard size={18}/> : inScripts ? <FileCode2 size={18}/> : view === 'fleet' || inFleetTerminal ? <Layers3 size={18}/> : server ? <Server size={18}/> : <MessageSquare size={18}/>}
          <span>{inDashboard ? 'Dashboard' : inScripts ? 'Scripts' : inFleetTerminal ? fleetTerminals[0]?.name || 'Fleet terminals' : view === 'fleet' ? 'Fleet Scripts' : server?.title || 'General chat'}</span>
          {inServer && <small className={configured ? 'connected' : ''}>{configured ? 'SSH profile set' : 'SSH setup required'}</small>}
        </div>
        {inFleetTerminal && <nav><button className="tab" onClick={() => setView(fleetReturnView.current)}>Back</button></nav>}
        {inServer && <nav>{serverTabs.map(([value,label,Icon]) =>
          <button key={value} className={view === value ? 'tab active' : 'tab'} aria-current={view === value ? 'page' : undefined} onClick={() => openTab(value)}><Icon size={15}/>{label}</button>)}
          <button className="icon" title={server.local ? 'Edit local server' : 'SSH connection settings'}
            aria-label={server.local ? 'Edit local server' : 'SSH connection settings'} onClick={openConnectionSettings}><Settings size={16}/></button>
        </nav>}
      </header>
      {error && <div className="notice" role="alert">{error}<button onClick={() => setError('')} aria-label="Dismiss"><X size={15}/></button></div>}
      {dashboardOpened && <Dashboard key={dashboardRevision} {...dashboard} visible={inDashboard}/>}
      {view === 'chat' && <Chat key={chatId || project || 'general'} thread={thread} server={server} busy={busy[chatId]}
        delta={deltas[chatId]} send={(message, model, replay) => send(message, model, thread, replay)} chooseModel={chooseModel} modelSettings={modelSettings}/>}
      {view === 'scripts' && script && <ScriptView key={script.id} script={script} sourceLimit={scriptSourceLimit}
        onSave={setScriptId} runner={scriptRunner(script)}/>}
      {view === 'new-script' && <ScriptView key="new-script" sourceLimit={scriptSourceLimit}
        onCancel={() => {
          setScriptId(script?.id || scripts[0]?.id || '');
          setView(scripts.length ? 'scripts' : 'chat');
        }}
        onSave={id => { setScriptId(id); setView('scripts'); }}/>}
      {view === 'files' && server && <Files key={JSON.stringify([project, server.local ? profiles[project] : undefined])}
        server={server} home={home} openLog={file => {
          setLogSelections(previous => ({ ...previous, [logSelectionKey]: { file, fromFiles: true, launchId: makeId() } }));
          openTab('logs');
        }}/>}
      {server && (view === 'logs' || mountedLogsKey === logsKey) && <ServerLogs key={JSON.stringify([logsKey, logSelection?.launchId])}
        visible={view === 'logs'} initialLog={logSelection} onOpen={file => {
          setLogSelections(previous => ({ ...previous, [logSelectionKey]: { ...previous[logSelectionKey], file, fromFiles: false } }));
        }}
        serverId={project} configured={configured} openSettings={openConnectionSettings} request={request} subscribe={bridge?.subscribe}/>}
      {view === 'processes' && server && <ProcessMonitor key={JSON.stringify([project, server.ip_address, profiles[project]])}
        serverId={project} configured={configured} openSettings={openConnectionSettings}
        request={request} subscribe={bridge?.subscribe}/>}
      {view === 'fleet' && <section className="fleet fleet-scripts">
        <div className="script-target-toolbar">
          <label>Script <select value={fleetScript?.id || ''} onChange={event => setFleetScriptId(event.target.value)}>
            {scripts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          {fleetScript && <button className="nav" onClick={() => { setScriptId(fleetScript.id); setView('scripts'); }}>Open script</button>}
        </div>
        {fleetScript && scriptRunner(fleetScript, true)}
      </section>}
      {view === 'updates' && <Fleet key={project} servers={server ? [server] : []} profiles={profiles} runs={runs} project={project} showError={showError} renderRunTerminal={renderRunTerminal}/>}
      {inServerTerminal && !serverTerminals.length && <div className="tool-empty">
        <TerminalIcon size={32}/><h2>SSH terminal</h2>
        {openingTerminals[project] ? <p role="status">Connecting to {server.title}…</p> :
          <button type="button" className="primary"
            onClick={configured ? () => startServerTerminal(project) : openConnectionSettings}>
            {configured ? 'Connect to ' + server.title : 'Set up SSH'}
          </button>}
      </div>}
      {(terminalGroup.pages.length > 1 || (inServerTerminal && serverTerminals.length > 0)) &&
        <div className="terminal-controls">
          {terminalGroup.pages.length > 1 && <nav className="terminal-group-tabs" aria-label="Terminal groups">
            {terminalGroup.pages.map((page, index) => {
              const start = index * terminalsPerPage + 1;
              return <button key={index} type="button" className={index === terminalGroup.page ? 'tab active' : 'tab'}
                aria-current={index === terminalGroup.page ? 'page' : undefined}
                onClick={() => selectTerminal(page[0].terminalId)}>
                {inFleetTerminal ? 'Servers' : 'Sessions'} {start}{page.length > 1 ? '–' + (start + page.length - 1) : ''}
              </button>;
            })}
          </nav>}
          {inServerTerminal && <button type="button" className="nav new-terminal" disabled={openingTerminals[project]}
            onClick={() => startServerTerminal(project)}>
            <Plus size={15}/>{openingTerminals[project] ? 'Connecting…' : 'New session'}
          </button>}
        </div>}
      {inFleetTerminal && !terminalGroup.panes.length && <div className="tool-empty">No open terminals</div>}
      <div className="terminal-grid" hidden={!terminalGroup.panes.length} data-panes={terminalGroup.panes.length}>
        {sessions.map(item => {
          const { terminalId, number, name, title } = item;
          const terminalChat = chats.find(chat => chat.id === item.terminalChatId);
          return <TerminalView key={terminalId} terminalId={terminalId} serverId={item.serverId}
            label={inFleetTerminal ? title : name || 'SSH ' + number}
            visible={terminalGroup.panes.includes(item)} autoFocus={terminalId === selectedTerminal}
            hasSudoPassword={profiles[item.serverId]?.hasSudoPassword} showError={showError}
            hasChat={Boolean(terminalChat)} newChat={() => newTerminalChat(item)}
            chat={terminalChat && <Chat key={terminalChat.id} compact thread={terminalChat}
              server={servers.find(server => server.id === item.serverId)} busy={busy[terminalChat.id]}
              delta={deltas[terminalChat.id]} send={(message, model, replay) => send(message, model, terminalChat, replay)}
              chooseModel={model => chooseModel(model, terminalChat.id)} modelSettings={modelSettings}/>}
            close={() => closeTerminal(item)}/>;
        })}
      </div>
    </main>
    {['add-local', 'edit-local', 'remove-local'].includes(modal) ? <LocalServerDialog key={modal} close={() => setModal('')}
      server={modal === 'add-local' ? undefined : settingsServer}
      profile={modal === 'edit-local' ? profiles[settingsServerId] : undefined}
      save={saveLocal} remove={modal !== 'add-local' ? removeLocal : undefined} removeOnly={modal === 'remove-local'}/>
      : modal && <SettingsDialog key={modal} type={modal} close={() => setModal('')} server={settingsServer} profile={profiles[settingsServerId]}
      light={light} theme={setLight} login={login} apiOrigin={apiOrigin} defaultOrigin={defaultOrigin}
      modelSettings={modelSettings} saveModelSettings={async values => {
        setModelSettings(await request('saveModelSettings', values));
      }}
      importCredentials={result => {
        setLocal(result.local);
        applyAccountInventory(result.account);
      }}
      disconnect={signedIn ? disconnect : undefined}
      saveProfile={async values => {
        const profile = await request('profile', { id: settingsServerId, ...values });
        setAccountProfiles(old => ({ ...old, [settingsServerId]: profile }));
      }}/>}
    {scriptReviews[0] && <ScriptReview key={scriptReviews[0].id} review={scriptReviews[0]} showError={showError}/>}
  </div>;
}

function Dashboard({ url, partition, visible }) {
  const guest = useRef(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('loading');

  useEffect(() => {
    const webview = guest.current;
    const loaded = () => setStatus('ready');
    const failed = event => {
      if (event.isMainFrame && event.errorCode !== -3) setStatus('error');
    };
    const crashed = () => setStatus('error');
    webview.addEventListener('did-finish-load', loaded);
    webview.addEventListener('did-fail-load', failed);
    webview.addEventListener('render-process-gone', crashed);
    webview.setAttribute('src', url);
    return () => {
      webview.removeEventListener('did-finish-load', loaded);
      webview.removeEventListener('did-fail-load', failed);
      webview.removeEventListener('render-process-gone', crashed);
    };
  }, [attempt, url]);

  return <section className="dashboard-view" hidden={!visible} aria-label="Transformable web dashboard">
    {status === 'loading' && <div className="notice" role="status">Loading transformable.app…</div>}
    {status === 'error' && <div className="tool-empty">
      <p role="alert">Couldn’t load the Transformable dashboard.</p>
      <button type="button" className="primary" onClick={() => {
        setStatus('loading');
        setAttempt(old => old + 1);
      }}>Try again</button>
    </div>}
    <webview key={attempt} ref={guest} partition={partition} title="transformable.app" hidden={status === 'error'} />
  </section>;
}

function scriptDescription(script) {
  if (script.kind === 'update') {
    return script.name === 'ubuntu-preflight.sh'
      ? 'Check Ubuntu version, disk space, package health, and reboot status before upgrading.'
      : 'Run preflight and install routine Ubuntu package upgrades in SSH terminals.';
  }

  const lines = script.source.trimStart().split('\n');
  if (lines[0].startsWith('#!')) lines.shift();
  for (const line of lines) {
    if (!line.trim()) continue;
    const comment = line.trim().match(/^#\s+(.+)$/)?.[1];
    if (!comment) break;
    if (!comment.startsWith('Ported from ')) return comment;
  }
  return '';
}

function ScriptView({ script, sourceLimit, onSave, onCancel, runner }) {
  const creating = !script;
  const [draft, setDraft] = useState(() => creating ? { name: '', source: '#!/bin/sh\n' } : null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const copy = script?.kind === 'update';
  const description = script && scriptDescription(script);
  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const updated = await request(creating ? 'createScript' : 'editScript', draft);
      if (!creating) setDraft(null);
      onSave(updated.id);
    } catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  return <section className="script-view">
    <div className="script-heading">
      <h1>{creating ? 'New script' : script.name}</h1>
      {!creating && !draft && <button className="nav" onClick={() => {
        const { id, revision, name, source } = script;
        setDraft({ id, revision, source, name: copy ? name.replace(/\.sh$/, '-custom.sh') : name });
      }}>{copy ? 'Edit a copy' : 'Edit script'}</button>}
    </div>
    {description && <p className="muted">{description}</p>}
    {!creating && !draft && runner}
    {draft ? <form className="script-editor" onSubmit={save}>
      <label>Filename<input value={draft.name} placeholder={creating ? 'my-script.sh' : undefined} autoFocus={creating}
        required maxLength={79} disabled={busy}
        onChange={event => setDraft({ ...draft, name: event.target.value })}/></label>
      <label>Shell script source<textarea value={draft.source} required maxLength={sourceLimit}
        spellCheck={false} disabled={busy} onChange={event => setDraft({ ...draft, source: event.target.value })}/></label>
      {error && <p role="alert" className="notice">{error}</p>}
      <div className="script-review-actions">
        <button type="button" className="nav" disabled={busy} onClick={creating ? onCancel : () => { setDraft(null); setError(''); }}>Cancel</button>
        <button className="primary" disabled={busy}>{creating ? 'Save script' : copy ? 'Save copy' : 'Save changes'}</button>
      </div>
    </form> : <pre tabIndex={0} aria-label="Shell script source"><code>{script.source}</code></pre>}
  </section>;
}

function ScriptRunner({ script, servers, profiles, fleet, addLocal, runs, setRuns, updateRuns, renderRunTerminal }) {
  const [selected, setSelected] = useState([]);
  const [filter, setFilter] = useState('');
  const [concurrency, setConcurrency] = useState(3);
  const [preflightChoice, setPreflightChoice] = useState(null);
  const preflight = script.preflight;
  const preflightEnabled = preflightChoice?.script === script ? preflightChoice.enabled : Boolean(preflight?.defaultEnabled);
  const upgrade = script.kind === 'update' && script.name === 'ubuntu-upgrade.sh';
  const run = Object.values(runs).reverse().find(run => run.scriptId === script.id);
  const eligible = item => profiles[item.id]?.inventoryAddress === item.ip_address && Boolean(profiles[item.id]);
  const targets = servers.filter(item => eligible(item) && selected.includes(item.id));
  const visible = servers.filter(item => String(item.title).toLowerCase().includes(filter.trim().toLowerCase()));
  const selectable = visible.filter(eligible);
  async function start(event) {
    event.preventDefault();
    const runId = makeId();
    const rows = targets.map(({ id, title }) => ({ id, title, status: 'Queued' }));
    setRuns(old => ({ ...old, [runId]: { id: runId, scriptId: script.id, pending: true, rows } }));
    let message = '';
    try {
      const ids = targets.map(item => item.id);
      if (upgrade) await request('batch', { ids, concurrency, parallel: fleet });
      else if (!await request('runScripts', { id: script.id, revision: script.revision, serverIds: ids, runId, preflightEnabled, fleet })) {
        message = 'Run canceled.';
      } else setPreflightChoice(choice => choice?.script === script ? null : choice);
    } catch (error) { message = error.message; }
    finally {
      setRuns(old => ({ ...old, [runId]: { ...old[runId], pending: false, message } }));
    }
  }
  return <form className="script-runner" onSubmit={start}>
    <h2>Run on servers</h2>
    {!servers.length ? <button type="button" className="nav" onClick={addLocal}><Plus size={16}/> Add local server</button>
      : <>
        <div className="script-target-toolbar">
          <input type="search" aria-label="Filter servers" placeholder="Find a server" value={filter} onChange={event => setFilter(event.target.value)}/>
          <button type="button" className="nav" disabled={!selectable.length || run?.pending}
            onClick={() => setSelected(old => [...new Set([...old, ...selectable.map(item => item.id)])])}>Select visible</button>
          <button type="button" className="nav" disabled={!selected.length || run?.pending} onClick={() => setSelected([])}>Clear</button>
        </div>
        <div className="script-targets" role="group" aria-label="Servers">
          {visible.map(item => <label key={item.id}>
            <input type="checkbox" checked={eligible(item) && selected.includes(item.id)} disabled={!eligible(item) || run?.pending}
              onChange={event => setSelected(old => event.target.checked ? [...old, item.id] : old.filter(id => id !== item.id))}/>
            <span>{item.title}</span><small>{eligible(item) ? profiles[item.id].host : 'SSH setup required'}</small>
          </label>)}
          {!visible.length && <p className="muted">No matching servers.</p>}
        </div>
        {preflight && <PreflightOption plan={preflight} enabled={preflightEnabled} disabled={run?.pending}
          onChange={enabled => setPreflightChoice({ script, enabled })}/>}
        <div className="script-target-toolbar">
          {upgrade && <label>Concurrent sessions <input type="number" min="1" max="8" value={concurrency}
            onChange={event => setConcurrency(event.target.value)}/></label>}
          <button className="primary" disabled={!targets.length || run?.pending}>
            {run?.pending ? 'Run in progress…' : upgrade ? 'Run preflight' : targets.length
              ? 'Review run on ' + targets.length + (targets.length === 1 ? ' server' : ' servers') : 'Review run'}
          </button>
          {upgrade && <button type="button" className="nav" onClick={() => request('stopBatch').catch(() => {})}>
            Stop starting updates
          </button>}
        </div>
      </>}
    {run?.message && <p role="status">{run.message}</p>}
    {upgrade && <UpdateRunHistory runs={updateRuns} renderRunTerminal={renderRunTerminal}/>}
    {!upgrade && run && !run.message && <div className="script-results" aria-label="Run results">
      {run.rows.map(row => <div key={row.id}>
        <details open={row.status === 'Blocked by preflight' || undefined}>
          <summary>{row.title}<span role="status">{row.status}</span></summary>
          {row.output && <TerminalOutput source={row.output}/>}
        </details>
        {renderRunTerminal(run.id, row.id)}
      </div>)}
    </div>}
  </form>;
}

function PreflightOption({ plan, enabled, disabled, onChange }) {
  const id = useId();
  return <div className="script-preflight">
    {plan.mode === 'required' ? <strong>Preflight required</strong> : onChange ? <label>
      <input type="checkbox" checked={enabled} disabled={disabled} aria-describedby={id}
        onChange={event => onChange(event.target.checked)}/>
      <strong>Run preflight</strong>
    </label> : <strong>Preflight {enabled ? 'on' : 'off'}</strong>}
    <p id={id}>{plan.description}</p>
  </div>;
}

function ScriptReview({ review, showError }) {
  const dialog = useRef(null);
  const deny = useRef(null);
  const [submitting, setSubmitting] = useState(false);
  const [preflightEnabled, setPreflightEnabled] = useState(Boolean(review.preflight?.enabled));
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    deny.current.focus();
    return () => element.close();
  }, []);
  async function decide(accepted) {
    setSubmitting(true);
    // Release the modal's focus trap before approval can open a terminal.
    dialog.current.close();
    try { await request('decideScript', { id: review.id, accepted, preflightEnabled }); }
    catch (error) {
      showError(error);
      setSubmitting(false);
      if (dialog.current?.isConnected) {
        dialog.current.showModal();
        deny.current.focus();
      }
    }
  }
  return <dialog className="script-review" ref={dialog} aria-labelledby="review-title" onCancel={event => {
    event.preventDefault();
    if (!submitting) decide(false);
  }}>
    <h2 id="review-title">{review.message}</h2>
    {review.detail && <p className="muted">{review.detail}</p>}
    {review.targets && <ul className="script-review-targets">{review.targets.map((target, index) => <li key={index}>{target}</li>)}</ul>}
    {review.preflight && <PreflightOption plan={review.preflight} enabled={preflightEnabled} disabled={submitting}
      onChange={review.preflight.selectable ? setPreflightEnabled : undefined}/>}
    {review.previousSource !== undefined ? <div className="script-comparison">
      <section><h3>Current source</h3><CodeBlock source={review.previousSource} language="bash" label="Current source"/></section>
      <section><h3>Proposed source</h3><CodeBlock source={review.source} language="bash" label="Proposed source"/></section>
    </div> : review.plainText ? <pre className="terminal-output" tabIndex={0}>{review.source}</pre>
      : <CodeBlock source={review.source} language="bash" label={review.sourceLabel || 'Shell script source'}/>}
    {review.terminalOnly && <p className="muted">Answer prompts in each server’s SSH terminal. The terminal stays open after the script exits.</p>}
    <div className="script-review-actions">
      <button className="nav" ref={deny} disabled={submitting} onClick={() => decide(false)}>Deny</button>
      <button className="primary" disabled={submitting} onClick={() => decide(true)}>
        {review.terminalOnly ? 'Approve in SSH terminals' : review.approvalLabel || 'Approve once'}
      </button>
    </div>
  </dialog>;
}

function ChatCopyButton({ text, label }) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const timeout = useRef(null);
  useEffect(() => () => clearTimeout(timeout.current), []);
  async function copy() {
    setError('');
    try {
      await request('terminalCopy', { text });
      setCopied(true);
      clearTimeout(timeout.current);
      timeout.current = setTimeout(() => setCopied(false), 1500);
    } catch (error) { setError(error.message); }
  }
  return <div className="chat-copy">
    <TerminalAction label={copied ? 'Copied to clipboard' : label} title={copied ? 'Copied' : label}
      onClick={copy} disabled={!text}>
      {copied ? <Check size={16}/> : <Copy size={16}/>}
    </TerminalAction>
    {error && <small role="alert">{error}</small>}
  </div>;
}

function Chat({ thread, server, busy, delta, send, chooseModel, modelSettings, compact }) {
  const [message, setMessage] = useState('');
  const [catalog, setCatalog] = useState(null);
  const [draftModel, setDraftModel] = useState('');
  const model = thread ? thread.model || '' : draftModel;
  const models = catalog?.models || [];
  useEffect(() => {
    if (!bridge) return;
    let mounted = true;
    setCatalog(null);
    function loadModels() {
      request('modelList').then(result => {
        if (mounted) setCatalog(result);
      }).catch(error => {
        if (mounted) setCatalog({ models: [], error: error.message });
      });
    }
    loadModels();
    window.addEventListener('focus', loadModels);
    return () => {
      mounted = false;
      window.removeEventListener('focus', loadModels);
    };
  }, [modelSettings]);
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [thread?.messages, delta]);
  function submit(event) {
    event.preventDefault();
    if (busy || !message.trim()) return;
    send(message.trim(), model);
    setMessage('');
  }
  const empty = !thread?.messages.length;
  const transcript = (thread?.messages || []).map(item =>
    `${item.role === 'user' ? 'You' : 'Assistant'}\n${item.content}`).join('\n\n');
  return <section className={'chat ' + (empty ? 'empty ' : '') + (compact ? 'compact-chat' : '')}>
    {!empty && <div className="chat-toolbar">
      <ChatCopyButton text={transcript + (busy && delta ? `\n\nAssistant\n${delta}` : '')} label="Copy chat thread"/>
    </div>}
    <div className="conversation">
      {empty ? <div className="welcome"><span className="welcome-icon">{server ? <Server size={30}/> : <Box size={30}/>}</span>
        <h1>{server ? 'Work on ' + server.title : 'What can I help with?'}</h1>
        <p>{server ? 'Ask about this server, share context, or review a proposed action.' : 'Start a conversation or open a server from the sidebar.'}</p>
        <div className="suggestions">{(server ? ['Check server uptime', 'Review disk usage'] : ['Plan a server update', 'Explain an SSH error']).map(prompt =>
          <button key={prompt} onClick={() => setMessage(prompt)}>{prompt}<ArrowRight size={14}/></button>)}</div>
      </div> : <div className="messages">{thread.messages.map((item, index) => {
        const replay = commandReplay(item);
        return <article key={index} className={item.role}>
        <b>{item.role === 'user' ? 'You' : 'Assistant'}</b>
        {item.role === 'assistant' ? <ChatContent content={item.content} code={item.code}/> : <div>{item.content}</div>}
          <div className="chat-message-actions">
            {(item.role === 'user' || replay || thread.messages.slice(0, index).some(message => message.role === 'user')) &&
              <TerminalAction label={replay ? 'Rerun command' : item.role === 'user' ? 'Resend message' : 'Retry reply'}
                disabled={busy} onClick={() => {
                  const prompt = replay ? 'Rerun command:\n' + replay.command : item.role === 'user' ? item.content
                    : thread.messages.slice(0, index).findLast(message => message.role === 'user').content;
                  send(prompt, model, replay || undefined);
                }}>
                <RotateCw size={16}/>
              </TerminalAction>}
            <ChatCopyButton text={item.content} label="Copy message"/>
          </div>
      </article>; })}
        {busy && <article className="assistant"><b>Assistant</b><ChatContent content={delta || 'Waiting for response…'}/></article>}
        <span ref={end}/></div>}
    </div>
    <form className="composer" onSubmit={submit}>
      <textarea value={message} placeholder={server ? 'Ask about this server…' : 'Ask anything…'} onChange={event => setMessage(event.target.value)} onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submit(event);
      }}/>
      <div className="composer-bottom">
        {(models.length > 0 || model) ? <label><select aria-label="Chat model" value={model} disabled={busy}
          onChange={event => (thread ? chooseModel : setDraftModel)(event.target.value)}>
          <option value="">{catalog?.model ? 'Default · ' + catalog.model : 'Automatic model'}</option>
          {model && !models.includes(model) && <option value={model}>{model} (saved)</option>}
          {models.map(id => <option key={id} value={id}>{id}</option>)}
        </select><ChevronDown size={13}/></label> : <small className="muted" title={catalog?.error}>
          {catalog?.model || (catalog ? 'Local model' : '')}
        </small>}
        {busy ? <button type="button" className="send" aria-label="Stop reply" onClick={() => request('stopChat', { id: thread.id }).catch(() => {})}><Square size={14}/></button>
          : <button className="send" disabled={!message.trim()} aria-label="Send message"><ArrowUp size={20}/></button>}
      </div>
    </form>
  </section>;
}

function SudoPasswordFields({ saved, disabled }) {
  return <>
    <label>Sudo password (optional)
      <input name="sudoPassword" type="password" autoComplete="new-password" disabled={disabled}
        placeholder={saved ? 'Leave blank to keep saved password' : undefined}/>
      <span className="muted">Encrypted on this device for SSH terminals.</span>
    </label>
    {saved && <label className="remember-login">
      <input name="removeSudoPassword" type="checkbox" disabled={disabled}/> Remove saved sudo password
    </label>}
  </>;
}

function LocalServerDialog({ close, server, profile, save, remove, removeOnly }) {
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(removeOnly);
  const title = confirmRemove ? 'Remove local server' : remove ? 'Edit local server' : 'Add local server';
  async function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setSaving(true);
    setError('');
    try {
      if (confirmRemove) {
        await remove();
      } else {
        await save(values);
        close();
      }
    } catch (error) { setError(error.message); }
    finally { setSaving(false); }
  }
  return <div className="overlay"><form className="dialog" onSubmit={submit} role="dialog" aria-modal="true" aria-label={title}>
    <div className="dialog-title"><h2>{title}</h2><button type="button" className="icon" disabled={saving} onClick={close} aria-label="Close"><X size={18}/></button></div>
    {confirmRemove ? <p>Remove {server.title} and close its SSH sessions? Its chats will be available under General Chats.</p> : <>
      <label>Server name<input name="title" defaultValue={server?.title} maxLength={120} required autoFocus disabled={saving}/></label>
      <label>SSH host or alias<input name="host" defaultValue={profile?.host ?? server?.ip_address} required disabled={saving}/></label>
      <label>SSH user (optional)<input name="user" defaultValue={profile?.user} disabled={saving}/></label>
      <label>SSH port (optional)<input name="port" type="number" min="1" max="65535" defaultValue={profile?.port} disabled={saving}/></label>
      <SudoPasswordFields saved={profile?.hasSudoPassword} disabled={saving}/>
      <ServerPromptField profile={profile} disabled={saving}/>
      <p>Saved on this device. The target must already be trusted in OpenSSH known hosts.</p>
    </>}
    {error && <div className="notice" role="alert">{error}</div>}
    <div className="local-server-actions">
      {remove && <button type="button" className="nav" autoFocus={removeOnly} disabled={saving} onClick={() => {
        if (removeOnly) return close();
        setError('');
        setConfirmRemove(!confirmRemove);
      }}>{confirmRemove ? 'Cancel' : 'Remove server'}</button>}
      <button className="primary" disabled={saving}>{saving ? 'Working…' : confirmRemove ? 'Remove server' : 'Save local server'}</button>
    </div>
  </form></div>;
}

function ServerPromptField({ profile, disabled }) {
  return <label>Custom model prompt (optional)
    <textarea name="systemPrompt" rows={5} maxLength={16000} defaultValue={profile?.systemPrompt || ''}
      placeholder="Use the default model prompt" disabled={disabled}/>
    <span className="muted">Replaces the default prompt for chats attached to this server. Leave blank to use the default. Action and approval instructions are always included.</span>
  </label>;
}

function SettingsDialog({ type, close, server, profile, light, theme, login, apiOrigin, defaultOrigin, disconnect, saveProfile,
  modelSettings, saveModelSettings, importCredentials }) {
  const [error, setError] = useState('');
  const [working, setSaving] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const saving = working || transferring;
  const [instance, setInstance] = useState(apiOrigin && apiOrigin !== defaultOrigin ? 'self-hosted' : 'cloud');
  const [baseUrl, setBaseUrl] = useState(modelSettings.baseUrl);
  const [modelOptions, setModelOptions] = useState([]);
  const title = {login: `Connect ${appName}`, ssh: 'SSH connection', settings: 'Settings'}[type];
  useEffect(() => {
    if (type !== 'settings' || !bridge) return;
    let mounted = true;
    request('modelList').then(({ models }) => {
      if (mounted) setModelOptions(models);
    }).catch(() => {});
    return () => { mounted = false; };
  }, [type, modelSettings.baseUrl]);
  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    const values = Object.fromEntries(new FormData(event.currentTarget));
    try {
      if (type === 'login') await login({ ...values, rememberMe: values.rememberMe === 'on' });
      else if (type === 'ssh') await saveProfile(values);
      else {
        await saveModelSettings({ baseUrl: values.baseUrl, defaultModelId: values.defaultModelId, systemPrompt: values.systemPrompt });
        theme(values.theme === 'light');
      }
      close();
    } catch (error) { setError(error.message); }
    finally { setSaving(false); }
  }
  async function leave(reconnect) {
    setSaving(true);
    setError('');
    try { await disconnect(reconnect); }
    catch (error) { setError(error.message); }
    finally { setSaving(false); }
  }
  return <div className="overlay"><form className="dialog" onSubmit={submit} role="dialog" aria-modal="true" aria-label={title}>
    <div className="dialog-title"><h2>{title}</h2><button type="button" className="icon" disabled={saving} onClick={close} aria-label="Close"><X size={18}/></button></div>
    {type === 'login' && <>
      <label>API instance<select name="instance" value={instance} disabled={saving} onChange={event => setInstance(event.target.value)}>
        <option value="cloud">Transformable Cloud ({defaultOrigin.replace('https://', '') || 'api.transformable.app'})</option>
        <option value="self-hosted">Self-hosted</option>
      </select></label>
      {instance === 'self-hosted' && <label>API host<input name="host" required disabled={saving}
        defaultValue={apiOrigin !== defaultOrigin ? apiOrigin : ''} placeholder="https://transformable.example.com"/></label>}
      <label>Email<input name="email" type="email" required autoFocus disabled={saving}/></label>
      <label>Password<input name="password" type="password" required disabled={saving}/></label>
      <label>Forge API key (optional)<input name="forgeKey" type="password" disabled={saving}/></label>
      <label className="remember-login"><input name="rememberMe" type="checkbox" disabled={saving}/> Remember me on this device</label>
    </>}
    {type === 'ssh' && <>
      <label>SSH host or alias<input name="host" required defaultValue={profile?.host || server?.ip_address} autoFocus/></label>
      <label>SSH user (optional with alias)<input name="user" defaultValue={profile ? profile.user : 'forge'}/></label>
      <label>Port (optional with alias)<input name="port" type="number" min="1" max="65535" defaultValue={profile?.port}/></label>
      <SudoPasswordFields saved={profile?.hasSudoPassword} disabled={saving}/>
      <ServerPromptField profile={profile} disabled={saving}/>
      <p>The target must already be trusted in OpenSSH known hosts.</p>
    </>}
    {type === 'settings' && <>
      <CredentialTransfer request={request} disabled={saving} setBusy={setTransferring} imported={importCredentials}/>
      <label>Theme<select name="theme" disabled={saving} defaultValue={light ? 'light' : 'dark'}><option value="dark">Dark</option><option value="light">Light</option></select></label>
      <label>LM Studio API base URL<input name="baseUrl" type="url" value={baseUrl} onChange={event => setBaseUrl(event.target.value)}
        placeholder="http://127.0.0.1:1234/v1" aria-describedby="model-base-url-hint" disabled={saving}/>
        <span id="model-base-url-hint" className="muted">Leave blank to use OPENAI_BASE_URL or the default shown above.</span>
      </label>
      <label>Default chat model<input name="defaultModelId" list="default-chat-models" defaultValue={modelSettings.defaultModelId}
        placeholder="Automatic" aria-describedby="default-model-hint" spellCheck={false} disabled={saving}/>
        <span id="default-model-hint" className="muted">Select or enter a model ID. Leave blank to use automatic selection.</span>
      </label>
      <datalist id="default-chat-models">
        {baseUrl.trim() === modelSettings.baseUrl && modelOptions.map(id => <option key={id} value={id}/>)}
      </datalist>
      <label>Default model prompt
        <textarea name="systemPrompt" rows={6} maxLength={16000} defaultValue={modelSettings.systemPrompt} disabled={saving}/>
        <span className="muted">Used unless a server has a custom prompt. Leave blank to restore the built-in default. Action and approval instructions are always included.</span>
      </label>
      {disconnect && <>
        <label>Connected API<input value={apiOrigin} readOnly/></label>
        <button type="button" className="nav" disabled={saving} onClick={() => leave(true)}><Server size={16}/> Switch API instance</button>
        <button type="button" className="nav" disabled={saving} onClick={() => leave(false)}>Sign out</button>
      </>}
    </>}
    {error && <div className="notice">{error}</div>}
    <button className="primary" disabled={saving}>{saving ? 'Working…' : type === 'login' ? 'Sign in' : 'Save settings'}</button>
  </form></div>;
}

function copyBufferText(buffer, cols) {
  const parts = [];
  for (let row = 0; row < buffer.length; row++) {
    const line = buffer.getLine(row);
    if (!line) continue;
    const next = buffer.getLine(row + 1);
    const wraps = next?.isWrapped;
    // A double-width character can wrap early and leave one unused cell.
    const wideWrap = wraps && next.getCell(0)?.getWidth() === 2 && line.getCell(cols - 1)?.getChars() === '';
    parts.push(line.translateToString(!wraps, 0, wideWrap ? cols - 1 : cols));
    if (!wraps) parts.push('\n');
  }
  return parts.join('').replace(/\n+$/, '');
}

function TerminalView({ terminalId, serverId, visible, close, label, autoFocus, hasSudoPassword, showError, hasChat, newChat, chat }) {
  const host = useRef(null);
  const instance = useRef(null);
  const [sudoPrompt, setSudoPrompt] = useState(null);
  const [fillingSudo, setFillingSudo] = useState(false);
  const [rebooting, setRebooting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [chatExpanded, setChatExpanded] = useState(false);
  const chatPanelId = useId();
  const copiedTimeout = useRef(null);
  useEffect(() => {
    const terminal = new Terminal({ fontSize: 13, cursorBlink: true, theme: terminalTheme, allowProposedApi: true });
    const fit = new FitAddon();
    terminal.loadAddon(fit); terminal.open(host.current);
    const highlighting = highlightTerminal(terminal);
    instance.current = terminal;
    const data = terminal.onData(data => request('terminalWrite', { terminalId, data }).catch(() => {}));
    const resize = terminal.onResize(({ cols, rows }) => request('terminalResize', { terminalId, cols, rows }).catch(() => {}));
    const observer = new ResizeObserver(() => { if (host.current?.clientWidth) fit.fit(); });
    observer.observe(host.current);
    const stop = bridge.subscribe(event => {
      if (event.terminalId !== terminalId) return;
      if (event.type === 'terminal') terminal.write(event.data);
      if (event.type === 'terminalSudoPrompt') setSudoPrompt(event.prompt);
    });
    request('terminalReady', { terminalId }).catch(() => {});
    return () => {
      instance.current = null;
      stop();
      observer.disconnect();
      resize.dispose();
      data.dispose();
      clearTimeout(copiedTimeout.current);
      highlighting.dispose();
      terminal.dispose();
    };
  }, [terminalId]);
  useEffect(() => { if (visible && autoFocus) instance.current?.focus(); }, [visible, autoFocus]);
  async function fillSudo() {
    setFillingSudo(true);
    try {
      await request('terminalFillSudo', { terminalId, prompt: sudoPrompt });
      instance.current?.focus();
    } catch (error) { showError(error); }
    finally { setFillingSudo(false); }
  }
  async function reboot() {
    setRebooting(true);
    try { await request('terminalReboot', { id: serverId }); }
    catch (error) { showError(error); }
    finally { setRebooting(false); }
  }
  function runCheck(check) {
    request('terminalCheck', { id: serverId, check }).catch(showError);
  }
  async function copyOutput() {
    const terminal = instance.current;
    if (!terminal) return;
    try {
      await new Promise(resolve => terminal.write('', resolve));
      if (instance.current !== terminal) return;
      const { normal, active } = terminal.buffer;
      const buffers = active.type === 'alternate' ? [normal, active] : [normal];
      const text = buffers.map(buffer => copyBufferText(buffer, terminal.cols)).filter(Boolean).join('\n');
      await request('terminalCopy', { text });
      if (instance.current !== terminal) return;
      setCopied(true);
      clearTimeout(copiedTimeout.current);
      copiedTimeout.current = setTimeout(() => setCopied(false), 1500);
    } catch (error) { showError(error); }
  }
  return <section className="terminal" hidden={!visible}>
    <div className="terminal-toolbar">
      {label && <span className="terminal-script-name" title={label}>{label}</span>}
      <div className="terminal-actions">
        <TerminalAction label="Fill sudo password" onClick={fillSudo}
          disabled={!sudoPrompt || !hasSudoPassword || fillingSudo}
          title={!hasSudoPassword ? 'Fill sudo password (save a password in server settings)' :
            sudoPrompt ? undefined : 'Fill sudo password (waiting for a sudo prompt)'}>
          <KeyRound size={16}/>
        </TerminalAction>
        <TerminalAction label="Failed services" onClick={() => runCheck('failed-services')}>
          <ListX size={16}/>
        </TerminalAction>
        <TerminalAction label="Recent warnings" onClick={() => runCheck('recent-warnings')}>
          <TriangleAlert size={16}/>
        </TerminalAction>
        <TerminalAction label="Reboot server" onClick={reboot} disabled={rebooting}>
          <RotateCw size={16}/>
        </TerminalAction>
        <TerminalAction label={chatExpanded ? 'Collapse chat' : hasChat ? 'Expand chat' : 'New chat'}
          expanded={chatExpanded} controls={chatPanelId} onClick={() => {
            if (!hasChat && !chatExpanded) newChat();
            setChatExpanded(expanded => !expanded);
          }}>
          <MessageSquare size={16}/>
        </TerminalAction>
        <TerminalAction onClick={copyOutput} label={copied ? 'Terminal output copied' : 'Copy all terminal output'}
          title={copied ? 'Copied' : 'Copy all terminal output'}>
          {copied ? <Check size={16}/> : <Copy size={16}/>}
        </TerminalAction>
        <TerminalAction label="Close session" onClick={close}>
          <X size={18}/>
        </TerminalAction>
      </div>
    </div>
    <div className="terminal-host" ref={host}/>
    <div id={chatPanelId} className="terminal-chat" hidden={!chatExpanded}>
      {chat}
    </div>
  </section>;
}

function Files({ server, home, openLog }) {
  const [local, setLocal] = useState({directory: home, entries: []});
  const [remote, setRemote] = useState({directory: '.', entries: []});
  const [selection, setSelection] = useState({});
  const [errors, setErrors] = useState({});
  const [transfers, setTransfers] = useState([]);
  const [split, setSplit] = useState(50);
  const splitRoot = useRef(null);
  const selectedRemote = remote.entries.find(item => item.name === selection.remote);
  async function list(side, directory) {
    try {
      const value = await request(side === 'local' ? 'localList' : 'remoteList', { id: server.id, directory });
      (side === 'local' ? setLocal : setRemote)(value);
      setSelection(old => ({...old, [side]: ''})); setErrors(old => ({...old, [side]: ''}));
    } catch (error) {
      setErrors(old => ({ ...old, [side]: error.message }));
    }
  }
  useEffect(() => { list('local', home); list('remote', '.'); }, []);
  useEffect(() => bridge?.subscribe(event => {
    if (event.type === 'transfer') setTransfers(old => old.map(item => item.id === event.transferId
      ? { ...item, status: event.status, percent: event.percent, speed: event.speed } : item));
  }), []);
  async function transfer(side, name) {
    if (!name || remote.directory === '.') return;
    const localPath = local.directory.replace(/\/$/, '') + '/' + name;
    const remotePath = remote.directory.replace(/\/$/, '') + '/' + name;
    const direction = side === 'local' ? 'upload' : 'download';
    const id = makeId();
    setTransfers(old => [{ id, name, status: 'Awaiting approval' }, ...old]);
    let status;
    try {
      status = await request('transfer', { id: server.id, transferId: id, direction, local: localPath, remote: remotePath })
        ? 'Completed' : 'Canceled';
    } catch (error) { status = /aborted/i.test(error.message) ? 'Canceled' : error.message; }
    setTransfers(old => old.map(item => item.id === id ? {...item, status} : item));
    if (status === 'Completed') await list(side === 'local' ? 'remote' : 'local', side === 'local' ? remote.directory : local.directory);
  }
  return <section className="files"><div className="file-split" ref={splitRoot} style={{gridTemplateColumns: 'minmax(0,' + split + 'fr) 6px minmax(0,' + (100 - split) + 'fr)'}}>
    {[['local',local,HardDrive,'Local'],['remote',remote,Server,server.title]].map(([side, data, Icon, title]) => <React.Fragment key={side}>
      {side === 'remote' && <div className="divider" role="separator" aria-label="Resize file panes" aria-orientation="vertical" aria-valuenow={split} aria-valuemin={25} aria-valuemax={75} tabIndex={0}
        onKeyDown={event => {
          if (['ArrowLeft','ArrowRight'].includes(event.key)) {
            event.preventDefault(); setSplit(value => Math.max(25, Math.min(75, value + (event.key === 'ArrowLeft' ? -3 : 3))));
          }
        }} onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)} onPointerMove={event => {
          if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
          const rect = splitRoot.current.getBoundingClientRect();
          setSplit(Math.round(Math.max(25, Math.min(75, (event.clientX - rect.left) / rect.width * 100))));
        }}/>}<div className="file-pane"
      onDragOver={event => event.preventDefault()} onDrop={event => {
        event.preventDefault();
        const from = side === 'local' ? 'remote' : 'local';
        const name = event.dataTransfer.getData('application/x-transformable-' + from);
        if (name && data.directory !== '.') transfer(from, name);
      }}>
      <h3><Icon size={17}/> {title}</h3>
      <form className="path" key={data.directory} onSubmit={event => { event.preventDefault(); list(side, new FormData(event.currentTarget).get('path')); }}>
        <button type="button" aria-label="Parent directory" onClick={() => list(side, data.directory.split('/').slice(0,-1).join('/') || '/')}><ArrowUp size={15}/></button>
        <input aria-label={title + ' path'} name="path" defaultValue={data.directory}/><button>Go</button>
      </form>
      <div className="file-pane-actions">
        <button className="transfer" disabled={!selection[side] || remote.directory === '.' || (side === 'remote' && selectedRemote?.kind !== '-')}
          onClick={() => transfer(side, selection[side])}>{side === 'local' ? <ArrowUpFromLine size={15}/> : <ArrowDownToLine size={15}/>} {side === 'local' ? 'Upload →' : '← Download'}</button>
        {side === 'remote' && <button className="transfer" disabled={!selectedRemote || remote.directory === '.'}
          onClick={() => openLog(remote.directory.replace(/\/$/, '') + '/' + selectedRemote.name)}><FileText size={15}/> Open as log</button>}
      </div>
      {errors[side] && <div className="notice" role="alert">{errors[side]}</div>}
      <div className="file-list"><table><thead><tr><th>Name</th><th>Size</th><th>Modified</th></tr></thead><tbody>
        {[...data.entries].sort((a,b) => Number(b.kind === 'd') - Number(a.kind === 'd') || a.name.localeCompare(b.name)).map(item => <tr key={item.name} className={selection[side] === item.name ? 'selected' : ''}>
          <td><button draggable={item.kind === '-'} onDragStart={event => event.dataTransfer.setData('application/x-transformable-' + side, item.name)} onClick={() => {
            if (item.kind === 'd') list(side, data.directory.replace(/\/$/, '') + '/' + item.name);
            else if (item.kind === '-' || (side === 'remote' && item.kind === 'l')) setSelection(old => ({ ...old, [side]: item.name }));
          }}>{item.kind === 'd' && <Folder size={15}/>} {item.name}</button></td>
          <td>{item.kind === '-' ? item.size : '—'}</td><td>{item.modified?.slice(0,16)}</td>
        </tr>)}
      </tbody></table></div>
    </div></React.Fragment>)}</div>
    <div className="queue"><b>Transfers</b>{transfers.length ? transfers.map(item => {
      const active = item.status === 'Transferring';
      return <article className="transfer-row" key={item.id}>
        <div className="transfer-details">
          <strong>{item.name}</strong>
          <span>{item.status}</span>
          {active && <button onClick={() => request('cancelTransfer', { transferId: item.id }).catch(() => {})}>Cancel</button>}
        </div>
        {active && <div className="transfer-progress">
          <progress max={100} value={item.percent} aria-label={`Transfer progress for ${item.name}`}/>
          <span>{item.percent === undefined ? 'Connecting…' : `${item.percent}% · ${item.speed}`}</span>
        </div>}
      </article>;
    }) : <p>No transfers</p>}</div>
  </section>;
}

function Fleet({ servers, profiles, runs, project, showError, login, renderRunTerminal }) {
  const [selected, setSelected] = useState([]);
  const [concurrency, setConcurrency] = useState(3);
  const [running, setRunning] = useState(false);
  const [check, setCheck] = useState('');
  async function start() {
    setRunning(true);
    try { await request('batch', project ? { ids: [project] } : { ids: selected, concurrency }); }
    catch (error) { showError(error); }
    finally { setRunning(false); }
  }
  return <section className="fleet">
    <h1>{project ? 'Server updates' : 'Fleet updates'}</h1>
    {!servers.length ? <div className="tool-empty"><Server size={32}/><p>Connect an account to load your servers.</p><button className="primary" onClick={login}>Connect {appName}</button></div> : <>
      <div className="fleet-actions">
        {!project && <label>Concurrent sessions <input type="number" min="1" max="8" value={concurrency} onChange={event => setConcurrency(event.target.value)}/></label>}
        <button className="primary" disabled={running || (project ? !profiles[project] : !selected.length)} onClick={start}>Run preflight</button>
        <button onClick={() => request('stopBatch').catch(showError)}>Stop starting updates</button>
        {project && <button onClick={() => request('recheck', { id: project }).then(setCheck).catch(showError)}>Recheck</button>}</div>
      {check && <TerminalOutput source={check}/>}
      <table><thead><tr><th>Server</th><th>Ubuntu</th><th>SSH</th><th>Saved report</th></tr></thead><tbody>{servers.map(item => <tr key={item.id}>
        <td><label>{!project && <input type="checkbox" disabled={!profiles[item.id]} checked={selected.includes(item.id)} onChange={event => setSelected(old => event.target.checked ? [...old,item.id] : old.filter(id => id !== item.id))}/>} {item.title}</label></td>
        <td>{item.ubuntu_version || '—'}</td><td>{profiles[item.id] ? 'Profile set' : 'Setup required'}</td><td>{item.last_update_check_at || '—'}</td></tr>)}</tbody></table>
    </>}
    <UpdateRunHistory runs={runs} project={project} renderRunTerminal={renderRunTerminal}/>
  </section>;
}

function UpdateRunHistory({ runs, project, renderRunTerminal }) {
  const [logs, setLogs] = useState([]);
  const visibleRuns = project ? runs.filter(run => run.rows.some(row => row.id === project)) : runs;
  return <div className="update-run-history">
    <h2>Run history</h2>
    {!visibleRuns.length && <p className="muted">No update runs yet.</p>}
    {visibleRuns.map(run => <div className="run" key={run.id}><b>{new Date(run.started).toLocaleString()}</b>
      <div className="run-rows">{run.rows.filter(row => !project || row.id === project).map(row => {
        const key = run.id + row.id;
        return <div key={key}>
          <button type="button" className={logs.includes(key) ? 'selected' : ''} onClick={() => setLogs(old => old.includes(key) ? old.filter(id => id !== key) : [...old,key])}>{row.title}<span>{row.phase}</span></button>
          {renderRunTerminal(run.id, row.id)}
        </div>;
      })}</div>
      <div className="logs">{run.rows.filter(row => logs.includes(run.id + row.id)).map(row => <div key={row.id}><b>{row.title}</b><TerminalOutput source={row.log || 'Waiting for output…'}/></div>)}</div>
    </div>)}
  </div>;
}

createRoot(document.getElementById('root')).render(<App/>);

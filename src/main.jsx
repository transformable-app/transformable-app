import React, { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, Archive, ArchiveRestore, ArrowDownToLine, ArrowRight, ArrowUp, ArrowUpFromLine, Box, Check, ChevronDown, Copy, FileCode2, FileText, Flame, Folder, HardDrive, Info, KeyRound, LayoutDashboard, Layers3, ListX, MessageSquare, Network, Plus, RotateCw, Search, Server, Settings, Square, Terminal as TerminalIcon, Trash2, TriangleAlert, X } from 'lucide-react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { ChatContent, CodeBlock, TerminalOutput } from './ChatContent.jsx';
import { ProcessMonitor } from './ProcessMonitor.jsx';
import { CredentialTransfer } from './CredentialTransfer.jsx';
import { RemoteControlDialog } from './RemoteControl.jsx';
import { ManagedServer } from './ManagedServer.jsx';
import { InfrastructureMap } from './InfrastructureMap.jsx';
import { ServerLogs } from './ServerLogs.jsx';
import { TerminalAction } from './TerminalAction.jsx';
import { commandReplay } from './chatRetry.js';
import { formatFileModified } from './fileDates.js';
import { fileLocationKey, readFileLocations, rememberFileLocation } from './fileLocations.js';
import { selectFile, selectedFileEntries, sortFileEntries } from './fileSelection.js';
import { fileDropPlan } from './fileDrag.js';
import { textQr } from './pairingQr.js';
import { highlightTerminal } from './highlightTerminal.js';
import { appThemes, getAppTheme } from './appThemes.js';
import { TerminalThemeContext } from './TerminalThemeContext.js';
import '@xterm/xterm/css/xterm.css';
import '@fontsource/lato/400.css';
import '@fontsource/lato/700.css';
import './terminal-font.css';
import './style.css';

const bridge = window.desktop;
const mobileBetaUrl = 'https://testflight.apple.com/join/fXQMPsxP';
const mobileBetaQr = textQr(mobileBetaUrl);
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
const serverTabs = [['chat','Chat',MessageSquare],['terminal','Terminal',TerminalIcon],['processes','Processes',Activity],['files','Files',Folder],['logs','Logs',FileText],['updates','Updates',Layers3],['manage','Apps',Box]];
const isLocalId = id => id.startsWith('local:');
const serverTabKey = (owner, id) => `serverTab:${JSON.stringify([isLocalId(id) ? '' : owner, id])}`;

function App() {
  const [accountServers, setAccountServers] = useState([]);
  const [backups, setBackups] = useState([]);
  const [backupPending, setBackupPending] = useState(false);
  const [local, setLocal] = useState({ servers: [], profiles: {} });
  const [owner, setOwner] = useState('');
  const [connectedAccount, setConnectedAccount] = useState(null);
  const [fleetInventory, setFleetInventory] = useState({ servers: [], profiles: {} });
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
  const [appUpdate, setAppUpdate] = useState(null);
  const [dismissedUpdate, setDismissedUpdate] = useState(() => localStorage.getItem('dismissedAppUpdate'));
  const [home, setHome] = useState('/');
  const [desktopBusy, setBusy] = useState({});
  const busy = { ...desktopBusy, ...Object.fromEntries(chats.filter(chat => chat.remote &&
    ['queued', 'streaming', 'awaiting_approval'].includes(chat.generation?.status)).map(chat => [chat.id, true])) };
  const [deltas, setDeltas] = useState({});
  const [sessions, setSessions] = useState([]);
  const [terminalAction, setTerminalAction] = useState('');
  const [sshConnections, setSSHConnections] = useState([]);
  const [sftpConnection, setSFTPConnection] = useState(null);
  const sshStatus = (id, scopeOwner = owner) => {
    const matches = sshConnections.filter(item => item.serverId === id && item.owner === (isLocalId(id) ? '' : scopeOwner));
    if (sftpConnection?.serverId === id && sftpConnection.owner === (isLocalId(id) ? '' : scopeOwner)) return 'connected';
    return matches.some(item => item.connected) ? 'connected' : matches.length ? 'connecting' : 'disconnected';
  };
  const [openingTerminals, setOpeningTerminals] = useState({});
  const terminalRequests = useRef(new Map());
  const activeTerminalServer = useRef('');
  const [selectedServerTerminals, setSelectedServerTerminals] = useState({});
  const [selectedFleetTerminal, setSelectedFleetTerminal] = useState(null);
  const [terminalReboots, setTerminalReboots] = useState({});
  const [fleetRunId, setFleetRunId] = useState(null);
  const openedFleetRuns = useRef(new Set());
  const fleetReturnView = useRef('fleet');
  const [light, setLight] = useState(localStorage.theme === 'light');
  const [appThemeId, setAppThemeId] = useState(() => getAppTheme(localStorage.getItem('appTheme') || localStorage.getItem('terminalTheme')).id);
  const appTheme = getAppTheme(appThemeId).modes[light ? 'light' : 'dark'];
  const terminalColors = appTheme.colors;
  const [ready, setReady] = useState(false);
  const [dashboard, setDashboard] = useState(null);
  const [dashboardOpened, setDashboardOpened] = useState(false);
  const [dashboardRevision, setDashboardRevision] = useState(0);
  const brandName = signedIn && companyName ? companyName : appName;
  const brandSubtitle = brandName.toLowerCase() === appName ? 'formable.app' : appName;
  const servers = [...local.servers, ...accountServers];
  const profiles = { ...local.profiles, ...accountProfiles };
  const fleetServers = [...local.servers, ...fleetInventory.servers.filter(item => !isLocalId(item.id))];
  const fleetProfiles = { ...fleetInventory.profiles, ...local.profiles,
    ...Object.fromEntries(Object.entries(accountProfiles).map(([id, profile]) => [JSON.stringify([owner, id]), profile])) };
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
  const serverTerminals = sessions.filter(item => item.serverId === project && (isLocalId(project) || (item.owner ?? owner) === owner));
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
  const terminalStatusTargets = JSON.stringify(terminalGroup.panes.map(item => [item.terminalId, item.serverId]));
  useEffect(() => {
    const targets = JSON.parse(terminalStatusTargets);
    let cancelled = false, timer;
    setTerminalReboots({});
    async function refresh() {
      const statuses = await Promise.all(targets.map(async ([terminalId, id]) => {
        try { return [terminalId, await request('terminalRebootStatus', { id, terminalId })]; }
        catch { return [terminalId, null]; }
      }));
      if (cancelled) return;
      setTerminalReboots(Object.fromEntries(statuses));
      timer = setTimeout(refresh, 30000);
    }
    if (targets.length) refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [terminalStatusTargets]);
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
  function renderRunTerminal(runId, serverId, scopeOwner = owner, status = '', output = '') {
    const session = sessions.find(run => run.runId === runId && run.serverId === serverId
      && (isLocalId(serverId) || (run.owner ?? owner) === scopeOwner));
    const rebootRequired = status === 'Reboot required' ||
      (status.startsWith('Blocked') && /\breboot (?:is )?required\b/i.test(output));
    return <>
      {session && <button type="button" className="nav run-terminal-link" onClick={() => openRunTerminal(session)}>
        <TerminalIcon size={15}/> Open terminal for {session.title}
      </button>}
      {rebootRequired && <button type="button" className="nav run-terminal-link" onClick={() =>
        request('terminalReboot', { id: serverId, owner: scopeOwner, runId }).catch(showError)}>
        <RotateCw size={15}/> Reboot server
      </button>}
    </>;
  }
  const inScripts = view === 'scripts' || view === 'new-script';
  const inDashboard = view === 'dashboard';
  const inServer = server && view !== 'fleet' && !inFleetTerminal && !inScripts && !inDashboard;
  const visibleChats = chats.filter(chat => !chat.desktopHidden && (!chat.project || chat.owner === (isLocalId(chat.project) ? '' : owner)));
  const generalChats = visibleChats.filter(chat => !chat.project
    || (isLocalId(chat.project) && !local.profiles[chat.project]));
  const showError = error => setError(error.message || String(error));
  useEffect(() => {
    if (!bridge) return;
    let receivedAppUpdate = false;
    let receivedSSHConnections = false;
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
      if (!receivedSSHConnections) setSSHConnections(result.sshConnections || []);
      if (!receivedAppUpdate) setAppUpdate(result.appUpdate);
      setReady(true);
    }).catch(showError);
    return bridge.subscribe(event => {
      if (event.type === 'sshConnections') {
        receivedSSHConnections = true;
        setSSHConnections(event.connections);
      }
      if (event.type === 'appUpdate') {
        receivedAppUpdate = true;
        setAppUpdate(event.update);
      }
      if (event.type === 'accountInventory') applyAccountInventory(event);
      if (event.type === 'runs') setRuns(event.runs);
      if (event.type === 'scripts') setScripts(event.scripts);
      if (event.type === 'scriptReview') setScriptReviews(old => [...old, event]);
      if (event.type === 'scriptReviewClosed') setScriptReviews(old => old.filter(review => review.id !== event.id));
      if (event.type === 'terminalSudoPrompt') {
        setSessions(old => old.map(item => item.terminalId === event.terminalId
          ? { ...item, sudoPrompt: event.prompt } : item));
      }
      if (event.type === 'scriptTerminal') {
        setSessions(old => [...old, event]);
        if (!event.remote && (!event.runId || !openedFleetRuns.current.has(event.runId))) {
          if (event.runId) openedFleetRuns.current.add(event.runId);
          openRunTerminal(event);
        }
      }
      if (event.type === 'scriptRunRow') setScriptRuns(old => {
        const run = old[event.runId];
        if (!run) return old;
        return { ...old, [event.runId]: { ...run, rows: run.rows.map(row =>
          row.id === (event.targetKey ?? event.serverId) ? { ...row, status: event.status, output: event.output } : row) } };
      });
      if (event.type === 'chatDelta') setDeltas(old => ({...old, [event.id]: event.text}));
      if (event.type === 'remoteChatChanged') {
        setChats(old => {
          const current = old.find(item => item.id === event.chat.id);
          if (current && current.revision > event.chat.revision) return old;
          return current ? old.map(item => item.id === event.chat.id ? event.chat : item) : [event.chat, ...old];
        });
      }
      if (event.type === 'chatProposal') setChats(old => old.map(chat => {
        if (chat.id !== event.id) return chat;
        const index = chat.messages.findLastIndex(message => message.role === 'user');
        return { ...chat, messages: chat.messages.map((message, i) => i === index
          ? { ...message, replay: event.replay } : message) };
      }));
    });
  }, []);
  const desktopChatSignature = JSON.stringify(chats.filter(chat => !chat.remote));
  useEffect(() => {
    if (ready) request('chats', { chats: JSON.parse(desktopChatSignature) }).catch(showError);
  }, [desktopChatSignature, ready]);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    document.documentElement.dataset.appTheme = appThemeId;
    for (const [token, color] of Object.entries(appTheme.ui)) document.documentElement.style.setProperty('--' + token, color);
    localStorage.theme = light ? 'light' : 'dark';
    localStorage.setItem('appTheme', appThemeId);
  }, [light, appThemeId, appTheme]);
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

  function select(id, nextChat = '', scopeOwner = owner) {
    setProject(id);
    if (nextChat || !id) {
      openTab('chat', id, scopeOwner);
    } else {
      const savedTab = localStorage.getItem(serverTabKey(scopeOwner, id));
      setView(serverTabs.some(([value]) => value === savedTab) ? savedTab : 'chat');
    }
    setChatId(nextChat || (id ? visibleChats.find(chat => chat.project === id && chat.owner === (isLocalId(id) ? '' : scopeOwner)) : generalChats[0])?.id || '');
  }
  function openTab(tab, id = project, scopeOwner = owner) {
    setView(tab);
    if (id) localStorage.setItem(serverTabKey(scopeOwner, id), tab);
  }
  function newChat(id = '', model = '', scopeOwner = owner) {
    const chat = { id: makeId(), project: id, owner: isLocalId(id) ? '' : scopeOwner, title: 'New chat', messages: [], model };
    setChats(old => [chat, ...old]);
    setProject(id); setChatId(chat.id); openTab('chat', id, scopeOwner);
    return chat;
  }
  function chooseModel(model, id = thread?.id) {
    setChats(old => old.map(item => item.id === id ? { ...item, model } : item));
  }
  function newTerminalChat(session) {
    const chat = { id: makeId(), project: session.serverId, owner: isLocalId(session.serverId) ? '' : (session.owner ?? owner),
      title: 'New chat', messages: [], model: '', runId: session.runId };
    setChats(old => [chat, ...old]);
    setSessions(old => old.map(item => item.terminalId === session.terminalId ? { ...item, terminalChatId: chat.id } : item));
  }
  function removeChat(chat, siblings) {
    if (busy[chat.id] || ['queued', 'streaming', 'awaiting_approval'].includes(chat.generation?.status) ||
        !window.confirm(chat.remote ? `Hide “${chat.title}” on desktop? Mobile history remains available.` : `Delete “${chat.title}” and its messages?`)) return;
    if (chat.remote) request('deleteRemoteConversation', { id: chat.id }).catch(showError);
    setChats(old => old.filter(item => item.id !== chat.id));
    setChatId(current => current === chat.id ? siblings.find(item => item.id !== chat.id)?.id || '' : current);
    setSessions(old => old.map(session => ({ ...session,
      chatId: session.chatId === chat.id ? '' : session.chatId,
      terminalChatId: session.terminalChatId === chat.id ? '' : session.terminalChatId })));
  }
  async function send(message, model, targetChat = thread, replay) {
    const chat = targetChat || newChat(project, model);
    if (busy[chat.id]) return;
    if (chat.remote) {
      try { await request('remoteDesktopMessage', { id: chat.id, content: message, model, idempotencyKey: makeId() }); }
      catch (error) { showError(error); }
      return;
    }
    const messages = [...chat.messages, { role: 'user', content: message }];
    setChats(old => old.map(item => item.id === chat.id
      ? { ...item, messages, title: chat.messages.length ? chat.title : message.slice(0, 42) } : item));
    setBusy(old => ({ ...old, [chat.id]: true }));
    try {
      const reply = await request('chat', { id: chat.id, serverId: chat.project, owner: chat.owner, runId: chat.runId, messages, model: chat.model, replay });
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
  function applyAccountInventory({ owner, servers, profiles, backups = [], connectedAccount = null, fleet = { servers: [], profiles: {} }, invalidated = [], backupSaved = true }) {
    setOwner(owner || '');
    setAccountServers(servers);
    setAccountProfiles(profiles);
    setBackups(backups);
    setConnectedAccount(connectedAccount);
    setFleetInventory(fleet);
    if (invalidated.length) forgetSessions(id => invalidated.includes(id));
    if (!backupSaved) setError('Could not save the Transformable server list on this device.');
  }
  function applyBackupResult(result) {
    if (owner !== (result.account.owner || '')) {
      if (project && !isLocalId(project)) select('');
      setScriptRuns(old => Object.fromEntries(Object.entries(old).flatMap(([id, run]) => {
        const rows = run.rows.filter(row => isLocalId(row.id));
        return rows.length ? [[id, { ...run, rows }]] : [];
      })));
      setScriptId('');
      setFleetScriptId('');
    }
    applyAccountInventory(result.account);
    setSignedIn(result.signedIn);
    setCompanyName(result.companyName);
    setScripts(result.scripts);
    setRuns(result.runs);
    if (!result.signedIn) {
      setDashboardOpened(false);
      if (inDashboard) select('');
    }
  }
  async function openBackup(backupOwner, id, createChat = false, forceChat = false) {
    if (backupPending) return;
    setBackupPending(true);
    try {
      let targetChats = chats;
      if (backupOwner !== owner) {
        const result = await request('selectBackup', { owner: backupOwner });
        if (result.canceled) return;
        applyBackupResult(result);
        targetChats = result.chats || [];
      }
      if (createChat) newChat(id, '', backupOwner);
      else {
        select(id, '', backupOwner);
        if (forceChat) {
          setChatId(targetChats.find(chat => chat.project === id && chat.owner === backupOwner)?.id || '');
          openTab('chat', id, backupOwner);
        }
      }
    } catch (error) { showError(error); }
    finally { setBackupPending(false); }
  }
  async function deleteBackup(backupOwner) {
    if (backupPending) return;
    setBackupPending(true);
    try {
      const result = await request('deleteBackup', { owner: backupOwner });
      if (!result.canceled) applyBackupResult(result);
    } catch (error) { showError(error); }
    finally { setBackupPending(false); }
  }
  function forgetSessions(matches, scopeOwner) {
    for (const id of terminalRequests.current.keys()) {
      if (matches(id)) terminalRequests.current.delete(id);
    }
    const keep = items => Object.fromEntries(Object.entries(items).filter(([id]) => !matches(id)));
    setOpeningTerminals(keep);
    setSelectedServerTerminals(keep);
    setSessions(old => old.filter(item => !matches(item.serverId)
      || (scopeOwner !== undefined && (item.owner ?? owner) !== scopeOwner)));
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
        return [...old, { terminalId, serverId, owner: isLocalId(serverId) ? '' : owner, number }];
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
  function hasSavedSudo(item) {
    const profile = isLocalId(item.serverId) || (item.owner ?? owner) === owner
      ? profiles[item.serverId] : fleetProfiles[JSON.stringify([item.owner, item.serverId])];
    return profile?.hasSudoPassword;
  }
  const waitingForSudo = sessions.filter(item => item.sudoPrompt && hasSavedSudo(item));
  async function actOnTerminals(action) {
    const closing = action === 'terminalClose';
    const targets = closing ? sessions : waitingForSudo;
    if (terminalAction || !targets.length) return;
    if (closing && !window.confirm(`Close all open terminals (${targets.length}) across all servers and Fleet runs? Running commands may be interrupted.`)) return;
    setTerminalAction(action);
    try {
      const results = await Promise.allSettled(targets.map(async ({ terminalId, sudoPrompt }) =>
        request(action, closing ? { terminalId } : { terminalId, prompt: sudoPrompt })));
      const succeeded = new Set(targets.filter((_, i) => results[i].status === 'fulfilled').map(item => item.terminalId));
      if (closing) setSessions(old => old.filter(item => !succeeded.has(item.terminalId)));
      const failure = results.find(result => result.status === 'rejected');
      if (failure) showError(new Error(`${targets.length - succeeded.size} of ${targets.length} terminal actions failed. ${failure.reason.message}`));
    } finally { setTerminalAction(''); }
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
    applyBackupResult(await request('disconnect'));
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
  async function removeBackupServer() {
    const result = await request('removeBackupServer', { id: settingsServerId, owner });
    localStorage.removeItem(serverTabKey(owner, settingsServerId));
    forgetSessions(id => id === settingsServerId, owner);
    applyBackupResult(result);
    setChats(result.chats);
    if (project === settingsServerId) select('', chatId);
    setModal('');
  }
  function openConnectionSettings() {
    setSettingsServerId(server.id);
    setModal(server.local ? 'edit-local' : 'ssh');
  }
  const loginAction = () => setModal('login');
  const addLocal = () => setModal('add-local');
  const scriptRunner = (item, parallelUpgrades = false) => <ScriptRunner key={owner} script={item}
    servers={fleetServers} profiles={fleetProfiles} parallelUpgrades={parallelUpgrades}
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
  function renderServers(items, backupOwner = '') {
    const active = !backupOwner || backupOwner === owner;
    return items.filter(item => item.title?.toLowerCase().includes(filter.toLowerCase())).map(item => <div key={item.id}>
      <div className={'project ' + (active && inServer && project === item.id ? 'selected' : '')}>
        <button title={`${item.title} · SSH ${sshStatus(item.id, backupOwner || owner)}`} disabled={backupPending} onClick={() => backupOwner ? openBackup(backupOwner, item.id) : select(item.id)}><Server size={15} className={sshStatus(item.id, backupOwner || owner) === 'connected' ? 'ssh-connected' : undefined}/><span className="server-name">{item.title}</span></button>
        <button title="New server chat" disabled={backupPending} onClick={() => backupOwner ? openBackup(backupOwner, item.id, true) : newChat(item.id)}><Plus size={14}/></button>
        {item.local && <button type="button" className="icon sidebar-action" title="Remove local server"
          aria-label={`Remove local server ${item.title}`} onClick={() => {
            setSettingsServerId(item.id);
            setModal('remove-local');
          }}><Trash2 size={14}/></button>}
      </div>
      {active && project === item.id && renderChats(visibleChats.filter(chat => chat.project === item.id), item.id)}
    </div>);
  }
  return <TerminalThemeContext.Provider value={terminalColors}><div className="shell">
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
      <button className={'nav ' + (view === 'infrastructure' ? 'selected' : '')} onClick={() => setView('infrastructure')}><Network size={17}/> Infrastructure Map</button>
      <button className={'nav ' + (view === 'fleet' ? 'selected' : '')} onClick={() => setView('fleet')}><Layers3 size={17}/> Fleet Scripts</button>
      <div className="side-label">SERVERS</div>
      {(!!servers.length || backups.some(backup => backup.servers.length)) && <label className="search"><Search size={14}/><input aria-label="Find a server" placeholder="Find a server" value={filter} onChange={event => setFilter(event.target.value)}/></label>}
      <div className="projects">
        <div className="side-label server-group">LOCAL</div>
        {renderServers(local.servers)}
        <button type="button" className="connect" disabled={!ready} onClick={addLocal}><Plus size={16}/> Add local server</button>
        {[...(connectedAccount && !backups.some(backup => backup.owner === connectedAccount.owner)
          ? [{ ...connectedAccount, companyName: connectedAccount.companyName || 'Transformable', liveOnly: true }] : []), ...backups].map(backup =>
          <section key={backup.owner} aria-label={backup.companyName}>
            <div className="side-label server-group company-group">
              <span className="company-title" title={backup.companyName}>{backup.companyName}</span>
              <span className="company-actions">
                {backup.owner === connectedAccount?.owner && signedIn && <button className="icon" aria-label="Refresh servers" title="Refresh servers" disabled={backupPending}
                  onClick={() => request('refresh').catch(showError)}><RotateCw size={14}/></button>}
                {!backup.liveOnly && <button type="button" className="icon" title={`Delete ${backup.companyName} backup`}
                  aria-label={`Delete ${backup.companyName} backup`} disabled={!ready || backupPending}
                  onClick={() => deleteBackup(backup.owner)}><Trash2 size={14}/></button>}
              </span>
            </div>
            <div className="backup-status">{backup.owner === connectedAccount?.owner && signedIn ? 'Connected' : 'Local backup'}</div>
            {renderServers(backup.owner === owner ? accountServers : backup.servers, backup.owner)}
          </section>)}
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
        <div className="heading">{inDashboard ? <LayoutDashboard size={18}/> : inScripts ? <FileCode2 size={18}/> : view === 'infrastructure' ? <Network size={18}/> : view === 'fleet' || inFleetTerminal ? <Layers3 size={18}/> : server ? <Server size={18} className={sshStatus(project) === 'connected' ? 'ssh-connected' : undefined}/> : <MessageSquare size={18}/>}
          <span>{inDashboard ? 'Dashboard' : inScripts ? 'Scripts' : inFleetTerminal ? fleetTerminals[0]?.name || 'Fleet terminals' : view === 'fleet' ? 'Fleet Scripts' : view === 'infrastructure' ? 'Infrastructure Map' : server?.title || 'General chat'}</span>
          {inServer && <small className={sshStatus(project) === 'connected' ? 'connected' : ''}>{!configured ? 'SSH setup required' : { connected: 'SSH connected', connecting: 'SSH connecting', disconnected: 'SSH disconnected' }[sshStatus(project)]}</small>}
        </div>
        {inFleetTerminal && <nav><button className="tab" onClick={() => setView(fleetReturnView.current)}>Back</button></nav>}
        {inServer && <nav>{serverTabs.map(([value,label,Icon]) =>
          <button key={value} className={view === value ? 'tab active' : 'tab'} aria-current={view === value ? 'page' : undefined} onClick={() => openTab(value)}><Icon size={15}/>{label}</button>)}
          <button className="icon" title={server.local ? 'Edit local server' : 'SSH connection settings'}
            aria-label={server.local ? 'Edit local server' : 'SSH connection settings'} onClick={openConnectionSettings}><Settings size={16}/></button>
        </nav>}
      </header>
      {appUpdate && appUpdate.version !== dismissedUpdate && <div className="notice app-update-notice">
        <span role="status">Transformable <strong>{appUpdate.version}</strong> is available.</span>
        <a href={appUpdate.url} target="_blank" rel="noopener noreferrer"><ArrowDownToLine size={15} aria-hidden="true"/> Download from GitHub</a>
        <button className="icon" type="button" aria-label="Dismiss update notification" onClick={() => {
          localStorage.setItem('dismissedAppUpdate', appUpdate.version);
          setDismissedUpdate(appUpdate.version);
        }}><X size={15} aria-hidden="true"/></button>
      </div>}
      {error && <div className="notice" role="alert">{error}<button onClick={() => setError('')} aria-label="Dismiss"><X size={15}/></button></div>}
      {dashboardOpened && <Dashboard key={dashboardRevision} {...dashboard} visible={inDashboard}/>}
      {view === 'infrastructure' && <InfrastructureMap key={connectedAccount?.owner || 'disconnected'} request={request} companyName={connectedAccount?.companyName || companyName} signedIn={signedIn} accountKey={connectedAccount?.owner || ''}
        serverStatus={id => sshStatus(String(id), connectedAccount?.owner || '')}
        onOpenServerChat={id => {
          if (connectedAccount?.owner && connectedAccount.owner !== owner) {
            openBackup(connectedAccount.owner, id, false, true);
          } else { select(id); openTab('chat', id); }
        }}/>}
      {view === 'chat' && <Chat key={chatId || project || 'general'} thread={thread} server={server} busy={busy[chatId]}
        delta={deltas[chatId]} send={(message, model, replay) => send(message, model, thread, replay)} chooseModel={chooseModel} modelSettings={modelSettings}/>}
      {view === 'scripts' && script && <ScriptView key={script.id} script={script} sourceLimit={scriptSourceLimit}
        onSave={setScriptId} onDelete={remaining => {
          setScripts(remaining);
          setScriptId(remaining[0]?.id || '');
          if (fleetScriptId === script.id) setFleetScriptId('');
        }} runner={scriptRunner(script)}/>}
      {view === 'new-script' && <ScriptView key="new-script" sourceLimit={scriptSourceLimit}
        onCancel={() => {
          setScriptId(script?.id || scripts[0]?.id || '');
          setView(scripts.length ? 'scripts' : 'chat');
        }}
        onSave={id => { setScriptId(id); setView('scripts'); }}/>}
      {view === 'files' && server && <Files key={JSON.stringify([fileLocationKey(owner, server), server.local ? profiles[project] : undefined])}
        connectionOwner={isLocalId(project) ? '' : owner} onConnectionChange={setSFTPConnection}
        server={server} locationKey={fileLocationKey(owner, server)} home={home} openLog={file => {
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
      {view === 'fleet' && <section className="fleet fleet-scripts script-target-layout">
        <div className="script-target-toolbar">
          <label>Script <select value={fleetScript?.id || ''} onChange={event => setFleetScriptId(event.target.value)}>
            {scripts.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          {fleetScript && <button className="nav" onClick={() => { setScriptId(fleetScript.id); setView('scripts'); }}>Open script</button>}
        </div>
        {fleetScript && scriptRunner(fleetScript, true)}
      </section>}
      {view === 'manage' && server && <ManagedServer key={JSON.stringify([owner, project])} server={server} owner={owner} request={request} signedIn={signedIn} addLocal={addLocal} openBackupFiles={directory => {
        rememberFileLocation(localStorage, fileLocationKey(owner, server), 'remote', directory); openTab('files');
      }}/>}
      {view === 'updates' && <Fleet key={project} servers={server ? [server] : []} profiles={profiles} runs={runs} project={project} projectOwner={owner} showError={showError} renderRunTerminal={renderRunTerminal}/>}
      {inServerTerminal && !serverTerminals.length && <div className="tool-empty">
        <TerminalIcon size={32}/><h2>SSH terminal</h2>
        {openingTerminals[project] ? <p role="status">Connecting to {server.title}…</p> :
          <button type="button" className="primary"
            onClick={configured ? () => startServerTerminal(project) : openConnectionSettings}>
            {configured ? 'Connect to ' + server.title : 'Set up SSH'}
          </button>}
      </div>}
      {(inFleetTerminal || inServerTerminal) && sessions.length > 0 &&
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
          <button type="button" className="nav" disabled={!!terminalAction || !waitingForSudo.length}
            title="Use each server’s saved password at active sudo prompts across all servers and Fleet runs"
            onClick={() => actOnTerminals('terminalFillSudo')}>Fill sudo in all ({waitingForSudo.length})</button>
          <button type="button" className="nav" disabled={!!terminalAction}
            onClick={() => actOnTerminals('terminalClose')}>Close all ({sessions.length})</button>
          {inServerTerminal && hasServerTerminals && <button type="button" className="nav new-terminal" disabled={openingTerminals[project]}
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
            rebootRequired={terminalReboots[terminalId] === true}
            hasSudoPassword={hasSavedSudo(item)} sudoPrompt={item.sudoPrompt} bulkBusy={!!terminalAction} showError={showError}
            hasChat={Boolean(terminalChat)} newChat={() => newTerminalChat(item)}
            chat={terminalChat && <Chat key={terminalChat.id} compact thread={terminalChat}
              server={isLocalId(item.serverId) || (item.owner ?? owner) === owner ? servers.find(server => server.id === item.serverId)
                : fleetServers.find(server => server.serverId === item.serverId && server.owner === item.owner)} busy={busy[terminalChat.id]}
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
      : modal === 'remote' ? <RemoteControlDialog request={request} close={() => setModal('')}/>
      : modal && <SettingsDialog key={modal} type={modal} close={() => setModal('')} openRemote={() => setModal('remote')} server={settingsServer} profile={profiles[settingsServerId]}
      light={light} theme={setLight} login={login} apiOrigin={apiOrigin} defaultOrigin={defaultOrigin}
      appThemeId={appThemeId} setAppThemeId={setAppThemeId}
      modelSettings={modelSettings} saveModelSettings={async values => {
        setModelSettings(await request('saveModelSettings', values));
      }}
      importCredentials={result => {
        setLocal(result.local);
        applyAccountInventory(result.account);
      }}
      disconnect={signedIn ? disconnect : undefined}
      removeServer={modal === 'ssh' ? removeBackupServer : undefined}
      saveProfile={async values => {
        const profile = await request('profile', { id: settingsServerId, ...values });
        setAccountProfiles(old => ({ ...old, [settingsServerId]: profile }));
      }}/>}
    {scriptReviews[0] && <ScriptReview key={scriptReviews[0].id} review={scriptReviews[0]} showError={showError}/>}
  </div></TerminalThemeContext.Provider>;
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

function ScriptView({ script, sourceLimit, onSave, onDelete, onCancel, runner }) {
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
  async function remove() {
    if (!window.confirm(`Delete “${script.name}” from Scripts?`)) return;
    setBusy(true);
    setError('');
    try { onDelete(await request('deleteScript', { id: script.id, revision: script.revision })); }
    catch (error) { setError(error.message); }
    finally { setBusy(false); }
  }
  return <section className={'script-view script-target-layout' + (draft ? ' editing' : '')}>
    <div className="script-heading">
      <h1>{creating ? 'New script' : script.name}</h1>
    </div>
    {description && <p className="muted">{description}</p>}
    {!creating && !draft && runner}
    {!creating && !draft && <div className="script-source-actions">
      <button className="nav" disabled={busy} onClick={() => {
        const { id, revision, name, source } = script;
        setDraft({ id, revision, source, name: copy ? name.replace(/\.sh$/, '-custom.sh') : name });
      }}>{copy ? 'Edit a copy' : 'Edit script'}</button>
      {!copy && <button type="button" className="icon" title="Delete script" aria-label={`Delete script ${script.name}`}
        disabled={busy} onClick={remove}><Trash2 size={16}/></button>}
    </div>}
    {!draft && error && <p role="alert" className="notice">{error}</p>}
    {draft ? <form className="script-editor" onSubmit={save}>
      <label>Filename<input value={draft.name} placeholder={creating ? 'my-script.sh' : undefined} autoFocus={creating}
        required maxLength={79} disabled={busy}
        onChange={event => setDraft({ ...draft, name: event.target.value })}/></label>
      <label className="script-source-field">Shell script source<textarea value={draft.source} required maxLength={sourceLimit}
        spellCheck={false} disabled={busy} onChange={event => setDraft({ ...draft, source: event.target.value })}/></label>
      {error && <p role="alert" className="notice">{error}</p>}
      <div className="script-review-actions">
        <button type="button" className="nav" disabled={busy} onClick={creating ? onCancel : () => { setDraft(null); setError(''); }}>Cancel</button>
        <button className="primary" disabled={busy}>{creating ? 'Save script' : copy ? 'Save copy' : 'Save changes'}</button>
      </div>
    </form> : <pre tabIndex={0} aria-label="Shell script source"><code>{script.source}</code></pre>}
  </section>;
}

function ScriptRunner({ script, servers, profiles, parallelUpgrades, addLocal, runs, setRuns, updateRuns, renderRunTerminal }) {
  const [selected, setSelected] = useState([]);
  const [filter, setFilter] = useState('');
  const [preflightChoice, setPreflightChoice] = useState(null);
  const preflight = script.preflight;
  const preflightEnabled = preflightChoice?.script === script ? preflightChoice.enabled : Boolean(preflight?.defaultEnabled);
  const upgrade = script.kind === 'update' && script.name === 'ubuntu-upgrade.sh';
  const run = Object.values(runs).reverse().find(run => run.scriptId === script.id);
  const eligible = item => profiles[item.id]?.inventoryAddress === item.ip_address && Boolean(profiles[item.id]);
  const targets = servers.filter(item => eligible(item) && selected.includes(item.id));
  const visible = servers.filter(item => (item.title + ' ' + (item.group || '')).toLowerCase().includes(filter.trim().toLowerCase()));
  const groups = Map.groupBy(visible, item => item.owner || '');
  const selectable = visible.filter(eligible);
  async function start(event) {
    event.preventDefault();
    const runId = makeId();
    const rows = targets.map(({ id, serverId, owner, title, group }) => ({ id, serverId: serverId || id, owner,
      title: group ? group + ' · ' + title : title, status: 'Queued' }));
    setRuns(old => ({ ...old, [runId]: { id: runId, scriptId: script.id, pending: true, rows } }));
    let message = '';
    try {
      const refs = targets.map(item => ({ id: item.serverId || item.id, owner: item.owner || '' }));
      if (upgrade) await request('batch', { targets: refs, parallel: parallelUpgrades });
      else if (!await request('runScripts', { id: script.id, revision: script.revision, targets: refs, runId, preflightEnabled })) {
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
          {Array.from(groups, ([scopeOwner, items]) => {
            const name = items[0].group || 'Local';
            return <section key={scopeOwner} aria-label={name + ' servers'}>
              <h3 className="script-target-group">{name}</h3>
              {items.map(item => <label key={item.id}>
                <input type="checkbox" checked={eligible(item) && selected.includes(item.id)} disabled={!eligible(item) || run?.pending}
                  onChange={event => setSelected(old => event.target.checked ? [...old, item.id] : old.filter(id => id !== item.id))}/>
                <span>{item.title}</span><small>{eligible(item) ? profiles[item.id].host : 'SSH setup required'}</small>
              </label>)}
            </section>;
          })}
          {!visible.length && <p className="muted">No matching servers.</p>}
        </div>
        {preflight && <PreflightOption plan={preflight} enabled={preflightEnabled} disabled={run?.pending}
          onChange={enabled => setPreflightChoice({ script, enabled })}/>}
        <div className="script-target-toolbar">
          <button className="primary" disabled={!targets.length || run?.pending}>
            {run?.pending ? 'Run in progress…' : targets.length
              ? (upgrade ? 'Run preflight on ' : 'Review run on ') + targets.length + (targets.length === 1 ? ' server' : ' servers')
              : upgrade ? 'Run preflight' : 'Review run'}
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
        {renderRunTerminal(run.id, row.serverId || row.id, row.owner, row.status, row.output)}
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
  const remoteBusy = thread?.remote && ['queued', 'streaming', 'awaiting_approval'].includes(thread.generation?.status);
  busy = busy || remoteBusy;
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
        {busy && !thread?.remote && <article className="assistant"><b>Assistant</b><ChatContent content={delta || 'Waiting for response…'}/></article>}
        {thread?.remote && thread.generation?.status === 'awaiting_approval' && <p role="status">Waiting for desktop action review…</p>}
        {thread?.remote && thread.generation?.error && <p role="alert">{thread.generation.error}</p>}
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
        {busy ? <button type="button" className="send" aria-label="Stop reply" onClick={() => request('stopChat', { id: thread.id, generationId: thread.generation?.id }).catch(() => {})}><Square size={14}/></button>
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
      <p>Saved on this device. Open Terminal to verify the host key and answer any SSH login prompts.</p>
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

function SettingsDialog({ type, close, openRemote, server, profile, light, theme, login, apiOrigin, defaultOrigin, disconnect, saveProfile,
  modelSettings, saveModelSettings, importCredentials, appThemeId, setAppThemeId, removeServer }) {
  const [error, setError] = useState('');
  const [working, setSaving] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [showMobileQr, setShowMobileQr] = useState(false);
  const saving = working || transferring;
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [instance, setInstance] = useState(apiOrigin && apiOrigin !== defaultOrigin ? 'self-hosted' : 'cloud');
  const [baseUrl, setBaseUrl] = useState(modelSettings.baseUrl);
  const [modelOptions, setModelOptions] = useState([]);
  const title = confirmRemove ? 'Remove backup server' : {login: `Connect ${appName}`, ssh: 'SSH connection', settings: 'Settings'}[type];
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
      if (confirmRemove) await removeServer();
      else if (type === 'login') await login({ ...values, rememberMe: values.rememberMe === 'on' });
      else if (type === 'ssh') await saveProfile(values);
      else {
        await saveModelSettings({ baseUrl: values.baseUrl, defaultModelId: values.defaultModelId, systemPrompt: values.systemPrompt });
        theme(values.theme === 'light');
        setAppThemeId(getAppTheme(values.appTheme).id);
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
  return <div className="overlay"><form className={'dialog' + (type === 'settings' ? ' settings-dialog' : '')} onSubmit={submit} role="dialog" aria-modal="true" aria-label={title}>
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
      <label className="remember-login"><input name="rememberMe" type="checkbox" disabled={saving}/> Remember me on this device</label>
    </>}
    {type === 'ssh' && (confirmRemove ? <p>Remove {server.title} from this device and close its SSH sessions? Its chats will move to General Chats. Saved SSH credentials and the remote server will be kept. Signing in again or refreshing servers can restore this entry.</p> : <>
      <label>SSH host or alias<input name="host" required defaultValue={profile?.host || server?.ip_address} autoFocus disabled={saving}/></label>
      <label>SSH user (optional with alias)<input name="user" defaultValue={profile ? profile.user : 'forge'} disabled={saving}/></label>
      <label>Port (optional with alias)<input name="port" type="number" min="1" max="65535" defaultValue={profile?.port} disabled={saving}/></label>
      <SudoPasswordFields saved={profile?.hasSudoPassword} disabled={saving}/>
      <ServerPromptField profile={profile} disabled={saving}/>
      <p>Open Terminal to verify the host key and answer any SSH login prompts.</p>
    </>)}
    {type === 'settings' && <div className="settings-columns">
      <div className="settings-fields">
        <label>App theme<select name="appTheme" disabled={saving} defaultValue={appThemeId}>
          {appThemes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <label>Mode<select name="theme" disabled={saving} defaultValue={light ? 'light' : 'dark'}><option value="dark">Dark</option><option value="light">Light</option></select></label>
        <label>LM Studio API base URL<input name="baseUrl" type="url" value={baseUrl} onChange={event => setBaseUrl(event.target.value)}
          placeholder="http://127.0.0.1:1234/v1" aria-describedby="model-base-url-hint" disabled={saving}/>
          <span id="model-base-url-hint" className="muted">Leave blank to use the default shown above.</span>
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
      </div>
      <div className="settings-transfer">
        <CredentialTransfer request={request} disabled={saving} setBusy={setTransferring} imported={importCredentials}/>
        <section className="settings-remote"><h3>Remote control</h3>
          <p>Pair mobile devices, approve their scripts, and allow or deny terminal access.</p>
          <button type="button" className="nav" disabled={saving} onClick={openRemote}><KeyRound size={16}/> Manage remote devices</button>
          <button type="button" className="nav" disabled={saving} onClick={() => window.open(mobileBetaUrl, '_blank', 'noopener,noreferrer')}>Connect from iOS transformable.app mobile Beta</button>
          <button type="button" className="nav" disabled={saving} aria-expanded={showMobileQr} aria-controls="mobile-beta-qr" onClick={() => setShowMobileQr(value => !value)}>{showMobileQr ? 'Hide QR code' : 'Show QR code'}</button>
          {showMobileQr && <div id="mobile-beta-qr">
            <svg className="mobile-beta-qr" viewBox={`0 0 ${mobileBetaQr.size} ${mobileBetaQr.size}`} role="img" aria-label="Scan to open the iOS mobile Beta on TestFlight" shapeRendering="crispEdges">
              <rect width={mobileBetaQr.size} height={mobileBetaQr.size} fill="#fff"/>
              <path d={mobileBetaQr.path} fill="#000"/>
            </svg>
            <p>Scan with your iPhone camera to open TestFlight.</p>
          </div>}
        </section>
      </div>
    </div>}
    {error && <div className="notice" role="alert">{error}</div>}
    <div className="local-server-actions">
      {removeServer && <button type="button" className="nav" disabled={saving} onClick={() => {
        setError('');
        setConfirmRemove(!confirmRemove);
      }}>{confirmRemove ? 'Cancel' : 'Remove server'}</button>}
      <button className="primary" disabled={saving}>{saving ? 'Working…' : confirmRemove ? 'Remove server' : type === 'login' ? 'Sign in' : 'Save settings'}</button>
    </div>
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

function TerminalView({ sudoPrompt, bulkBusy, terminalId, serverId, visible, close, label, autoFocus, rebootRequired, hasSudoPassword, showError, hasChat, newChat, chat }) {
  const terminalTheme = useContext(TerminalThemeContext);
  const host = useRef(null);
  const instance = useRef(null);
  const highlighting = useRef(null);
  const [fillingSudo, setFillingSudo] = useState(false);
  const [rebooting, setRebooting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [chatExpanded, setChatExpanded] = useState(false);
  const chatPanelId = useId();
  const copiedTimeout = useRef(null);
  useEffect(() => {
    const terminal = new Terminal({ fontFamily: '"Meslo Terminal", Menlo, Monaco, Consolas, "Liberation Mono", monospace', fontSize: 14, cursorBlink: true, theme: terminalTheme, allowProposedApi: true });
    const fit = new FitAddon();
    terminal.loadAddon(fit); terminal.open(host.current);
    const syntax = highlightTerminal(terminal, terminalTheme);
    highlighting.current = syntax;
    instance.current = terminal;
    const data = terminal.onData(data => request('terminalWrite', { terminalId, data }).catch(() => {}));
    const resize = terminal.onResize(({ cols, rows }) => request('terminalResize', { terminalId, cols, rows }).catch(() => {}));
    const observer = new ResizeObserver(() => { if (host.current?.clientWidth) fit.fit(); });
    observer.observe(host.current);
    const stop = bridge.subscribe(event => {
      if (event.terminalId !== terminalId) return;
      if (event.type === 'terminal') terminal.write(event.data);
    });
    request('terminalReady', { terminalId }).catch(() => {});
    return () => {
      instance.current = null;
      stop();
      observer.disconnect();
      resize.dispose();
      data.dispose();
      clearTimeout(copiedTimeout.current);
      highlighting.current = null;
      syntax.dispose();
      terminal.dispose();
    };
  }, [terminalId]);
  useEffect(() => {
    if (instance.current) instance.current.options.theme = terminalTheme;
    highlighting.current?.setTheme(terminalTheme);
  }, [terminalTheme]);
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
    try { await request('terminalReboot', { id: serverId, terminalId }); }
    catch (error) { showError(error); }
    finally { setRebooting(false); }
  }
  function runCheck(check) {
    request('terminalCheck', { id: serverId, terminalId, check }).catch(showError);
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
  return <section className="terminal" hidden={!visible}
    style={{ backgroundColor: terminalTheme.background, color: terminalTheme.foreground,
      '--terminal-hover': `color-mix(in srgb, ${terminalTheme.background}, ${terminalTheme.foreground} 10%)`,
      '--terminal-border': `color-mix(in srgb, ${terminalTheme.background}, ${terminalTheme.foreground} 25%)` }}>
    <div className="terminal-toolbar">
      {label && <button type="button" className="terminal-script-name" title={'Focus terminal: ' + label}
        onClick={() => instance.current?.focus()}>{label}</button>}
      {rebootRequired && <span className="terminal-reboot-status" role="status">Reboot required</span>}
      <div className="terminal-actions">
        <TerminalAction label="Fill sudo password" onClick={fillSudo}
          disabled={!sudoPrompt || !hasSudoPassword || fillingSudo || bulkBusy}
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
        <TerminalAction label={rebootRequired ? 'Reboot server (reboot required)' : 'Reboot server'}
          attention={rebootRequired} onClick={reboot} disabled={rebooting}>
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

function Files({ server, locationKey, home, openLog, connectionOwner, onConnectionChange }) {
  const [showInfo, setShowInfo] = useState(() => localStorage.getItem('showFileInfo') !== 'false');
  const infoId = useId();
  useEffect(() => { localStorage.setItem('showFileInfo', String(showInfo)); }, [showInfo]);
  const [initialDirectories] = useState(() => readFileLocations(localStorage, locationKey, home));
  const [local, setLocal] = useState({directory: initialDirectories.local, entries: []});
  const [remote, setRemote] = useState({directory: initialDirectories.remote, entries: []});
  const [selection, setSelection] = useState({});
  const [errors, setErrors] = useState({});
  const [transfers, setTransfers] = useState([]);
  const [folderForm, setFolderForm] = useState(null);
  const [archiveForm, setArchiveForm] = useState(null);
  const [archiveStatus, setArchiveStatus] = useState({});
  const [archiveWarnings, setArchiveWarnings] = useState({});
  const [working, setWorking] = useState({});
  const [refreshingRemote, setRefreshingRemote] = useState(false);
  const [localAccessDirectory, setLocalAccessDirectory] = useState(null);
  const [dropTarget, setDropTarget] = useState('');
  const [moveStatus, setMoveStatus] = useState({});
  const activeDrag = useRef(null);
  const moving = useRef(new Set());
  const [split, setSplit] = useState(50);
  const splitRoot = useRef(null);
  const listRequests = useRef({ local: 0, remote: 0 });
  const directories = useRef({});
  directories.current = { local: local.directory, remote: remote.directory };
  const selected = { local: selectedFileEntries(local.entries, selection.local), remote: selectedFileEntries(remote.entries, selection.remote) };
  const selectedRemote = selected.remote.length === 1 ? selected.remote[0] : null;
  function select(side, name, modifiers) {
    const entries = side === 'local' ? local.entries : remote.entries;
    setSelection(old => ({ ...old, [side]: selectFile(entries, old[side], name, modifiers) }));
  }
  async function list(side, directory, fallback) {
    const requestId = ++listRequests.current[side];
    try {
      const value = await request(side === 'local' ? 'localList' : 'remoteList', { id: server.id, directory });
      if (listRequests.current[side] !== requestId) return;
      if (side === 'remote') onConnectionChange({ serverId: server.id, owner: connectionOwner });
      (side === 'local' ? setLocal : setRemote)(value);
      rememberFileLocation(localStorage, locationKey, side, value.directory);
      if (side === 'local') setLocalAccessDirectory(null);
      setSelection(old => ({...old, [side]: null})); setErrors(old => ({...old, [side]: ''}));
    } catch (error) {
      if (listRequests.current[side] !== requestId) return;
      if (side === 'remote') onConnectionChange(null);
      if (side === 'local' && /permission denied|operation not permitted/i.test(error.message)) {
        setLocalAccessDirectory(directory);
        setErrors(old => ({ ...old, [side]: error.message }));
        return;
      }
      if (fallback !== undefined && fallback !== directory) return list(side, fallback);
      setErrors(old => ({ ...old, [side]: error.message }));
    }
  }
  useEffect(() => {
    list('local', initialDirectories.local, home);
    list('remote', initialDirectories.remote, '.');
    return () => {
      listRequests.current.local++;
      listRequests.current.remote++;
      onConnectionChange(null);
    };
  }, []);
  async function chooseLocalFolder() {
    try {
      const directory = await request('chooseLocalFolder', { directory: localAccessDirectory || local.directory });
      if (directory) await list('local', directory);
    } catch (error) {
      setErrors(old => ({ ...old, local: error.message }));
    }
  }
  async function refreshRemote() {
    setRefreshingRemote(true);
    try { await list('remote', remote.directory); }
    finally { setRefreshingRemote(false); }
  }
  useEffect(() => bridge?.subscribe(event => {
    if (event.type === 'transfer') setTransfers(old => old.map(item => item.id === event.transferId
      ? { ...item, status: event.status, percent: event.percent, speed: event.speed, file: event.file } : item));
  }), []);
  const join = (directory, name) => directory.replace(/\/$/, '') + '/' + name;
  async function transfer(side, items, destination, source) {
    if (remote.directory === '.') return;
    source ||= side === 'local' ? local.directory : remote.directory;
    destination ||= side === 'local' ? remote.directory : local.directory;
    const direction = side === 'local' ? 'upload' : 'download';
    const batch = items.filter(item => ['-', 'd'].includes(item.kind)).map(item => ({ ...item, id: makeId(), status: 'Queued' }));
    setTransfers(old => [...batch, ...old]);
    let completed = false;
    for (const { id, name, kind } of batch) {
      const localPath = join(side === 'local' ? source : destination, name);
      const remotePath = join(side === 'local' ? destination : source, name);
      setTransfers(old => old.map(item => item.id === id ? { ...item, status: 'Awaiting approval' } : item));
      let status;
      try {
        status = await request('transfer', { id: server.id, transferId: id, direction, local: localPath, remote: remotePath, kind })
          ? 'Completed' : 'Canceled';
      } catch (error) { status = /aborted/i.test(error.message) ? 'Canceled' : error.message; }
      setTransfers(old => old.map(item => item.id === id ? {...item, status} : item));
      completed ||= status === 'Completed';
    }
    if (completed) {
      const targetSide = side === 'local' ? 'remote' : 'local';
      await list(targetSide, directories.current[targetSide]);
    }
  }
  async function move(side, source, destination) {
    if (working[side] || moving.current.has(side)) return;
    moving.current.add(side);
    setWorking(old => ({ ...old, [side]: true }));
    setErrors(old => ({ ...old, [side]: '' }));
    setMoveStatus(old => ({ ...old, [side]: 'Moving…' }));
    try {
      const result = await request('moveEntries', { id: server.id, side, directory: source.directory, destination,
        entries: source.items.map(({ name, kind }) => ({ name, kind })) });
      if (!result) { setMoveStatus(old => ({ ...old, [side]: '' })); return; }
      await list(side, directories.current[side]);
      setMoveStatus(old => ({ ...old, [side]: result.moved.length
        ? `Moved ${result.moved.length} ${result.moved.length === 1 ? 'item' : 'items'}.` : '' }));
      if (result.errors.length) setErrors(old => ({ ...old, [side]: result.errors.map(item => `${item.name}: ${item.message}`).join('\n') }));
    } catch (error) {
      await list(side, directories.current[side]);
      setMoveStatus(old => ({ ...old, [side]: '' }));
      setErrors(old => ({ ...old, [side]: error.message }));
    } finally {
      moving.current.delete(side);
      setWorking(old => ({ ...old, [side]: false }));
    }
  }
  function dragOver(event, side, directory) {
    if (!['local', 'remote'].some(from => event.dataTransfer.types.includes('application/x-transformable-' + from))) return;
    event.stopPropagation();
    const plan = !working[side] && fileDropPlan(activeDrag.current, side, directory, server.id);
    event.dataTransfer.dropEffect = plan?.operation || 'none';
    if (plan) event.preventDefault();
    setDropTarget(plan ? side + ':' + directory : '');
  }
  function drop(event, side, directory) {
    event.preventDefault(); event.stopPropagation(); setDropTarget('');
    if (working[side]) return;
    for (const from of ['local', 'remote']) {
      const data = event.dataTransfer.getData('application/x-transformable-' + from);
      if (!data) continue;
      try {
        const source = { ...JSON.parse(data), side: from };
        const plan = fileDropPlan(source, side, directory, server.id);
        if (plan?.operation === 'move') move(side, source, directory);
        else if (plan?.operation === 'copy') transfer(from, source.items, directory, source.directory);
      } catch { /* Ignore invalid drag data. */ }
      break;
    }
    activeDrag.current = null;
  }
  async function createFolder(event) {
    event.preventDefault();
    const { side, directory } = folderForm;
    const name = new FormData(event.currentTarget).get('name');
    setWorking(old => ({ ...old, [side]: true }));
    try {
      if (await request('createFolder', { id: server.id, side, directory, name })) {
        setFolderForm(null); await list(side, directories.current[side]);
      }
    } catch (error) { setErrors(old => ({ ...old, [side]: error.message })); }
    finally { setWorking(old => ({ ...old, [side]: false })); }
  }
  async function deleteSelected(side, directory) {
    const entries = selected[side].map(({ name, kind }) => ({ name, kind }));
    if (working[side] || !entries.length) return;
    setWorking(old => ({ ...old, [side]: true }));
    setErrors(old => ({ ...old, [side]: '' }));
    try {
      const result = await request('deleteEntries', { id: server.id, side, directory, entries });
      if (result) {
        await list(side, directories.current[side]);
        if (result.errors.length) setErrors(old => ({ ...old, [side]: result.errors.map(item => `${item.name}: ${item.message}`).join('\n') }));
      }
    } catch (error) {
      await list(side, directories.current[side]);
      setErrors(old => ({ ...old, [side]: error.message }));
    } finally { setWorking(old => ({ ...old, [side]: false })); }
  }
  async function archiveSelected(side, operation, entries, directory, archiveName) {
    if (working[side]) return;
    setWorking(old => ({ ...old, [side]: true }));
    setErrors(old => ({ ...old, [side]: '' }));
    setArchiveWarnings(old => ({ ...old, [side]: [] }));
    setArchiveStatus(old => ({ ...old, [side]: operation === 'create' ? 'Creating archive…' : 'Extracting archives…' }));
    try {
      const result = await request(side === 'local' ? 'localArchive' : 'remoteArchive', { id: server.id, operation, directory,
        entries: entries.map(({ name, kind }) => ({ name, kind })), archiveName });
      if (!result) { setArchiveStatus(old => ({ ...old, [side]: '' })); return; }
      await list(side, directories.current[side]);
      setArchiveWarnings(old => ({ ...old, [side]: result.warnings || [] }));
      if (result.completed.length) {
        if (operation === 'create') setArchiveForm(old => old?.side === side ? null : old);
        setArchiveStatus(old => ({ ...old, [side]: operation === 'create' ? `Created ${result.completed[0]}.`
          : `Extracted ${result.completed.length} ${result.completed.length === 1 ? 'archive' : 'archives'}.` }));
      } else setArchiveStatus(old => ({ ...old, [side]: '' }));
      if (result.errors.length) setErrors(old => ({ ...old, [side]: result.errors.map(item => `${item.name}: ${item.message}`).join('\n') }));
    } catch (error) {
      setArchiveStatus(old => ({ ...old, [side]: '' }));
      setErrors(old => ({ ...old, [side]: error.message }));
    } finally { setWorking(old => ({ ...old, [side]: false })); }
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
        }}/>}<div className={'file-pane' + (dropTarget === side + ':' + data.directory ? ' file-drop-target' : '')}
      onDragOver={event => dragOver(event, side, data.directory)} onDrop={event => drop(event, side, data.directory)}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget)) setDropTarget(''); }}>
      <h3><Icon size={17}/> {title}</h3>
      <form className="path" key={data.directory} onSubmit={event => { event.preventDefault(); list(side, new FormData(event.currentTarget).get('path')); }}>
        <button type="button" aria-label="Parent directory"
          className={dropTarget === side + ':' + (data.directory.split('/').slice(0,-1).join('/') || '/') ? 'file-drop-target' : ''}
          onDragOver={event => dragOver(event, side, data.directory.split('/').slice(0,-1).join('/') || '/')}
          onDrop={event => drop(event, side, data.directory.split('/').slice(0,-1).join('/') || '/')}
          onClick={() => list(side, data.directory.split('/').slice(0,-1).join('/') || '/')}><ArrowUp size={15}/></button>
        <input aria-label={title + ' path'} name="path" defaultValue={data.directory}/><button>Go</button>
        {side === 'local' && <button type="button" onClick={chooseLocalFolder}>Choose folder</button>}
        {side === 'remote' && <button type="button" className="icon" aria-label="Refresh remote files" title="Refresh remote files"
          disabled={refreshingRemote} aria-busy={refreshingRemote} onClick={refreshRemote}><RotateCw size={15}/></button>}
      </form>
      <div className="file-pane-actions">
        <button className="transfer" disabled={!selected[side].some(item => ['-', 'd'].includes(item.kind)) || remote.directory === '.'}
          onClick={() => transfer(side, selected[side])}>{side === 'local' ? <ArrowUpFromLine size={15}/> : <ArrowDownToLine size={15}/>} {side === 'local' ? 'Upload →' : '← Download'}{selected[side].length > 1 && ` (${selected[side].filter(item => ['-', 'd'].includes(item.kind)).length})`}</button>
        <button className="transfer" disabled={working[side] || data.directory === '.'}
          onClick={() => { setErrors(old => ({ ...old, [side]: '' })); setArchiveForm(old => old?.side === side ? null : old);
            setFolderForm({ side, directory: data.directory }); }}><Plus size={15}/> New folder</button>
        <button className="transfer" disabled={working[side] || data.directory === '.' || !selected[side].length || selected[side].some(item => !['-', 'd', 'l'].includes(item.kind))}
          onClick={() => deleteSelected(side, data.directory)}><Trash2 size={15}/> {working[side] ? 'Working…' : `Delete selected${selected[side].length ? ` (${selected[side].length})` : ''}`}</button>
        {side === 'remote' && <button className="transfer" disabled={!selectedRemote || remote.directory === '.'}
          onClick={() => openLog(remote.directory.replace(/\/$/, '') + '/' + selectedRemote.name)}><FileText size={15}/> Open as log</button>}
        <div className={'file-archive-actions' + (side === 'local' ? ' file-archive-actions-local' : '')}>
          <button className="transfer" disabled={working[side] || data.directory === '.' || !selected[side].length || selected[side].some(item => !['-', 'd', 'l'].includes(item.kind))}
            onClick={() => { setErrors(old => ({ ...old, [side]: '' })); setArchiveStatus(old => ({ ...old, [side]: '' })); setFolderForm(old => old?.side === side ? null : old);
              setArchiveForm({ side, directory: data.directory, entries: selected[side], name: selected[side].length === 1 ? selected[side][0].name + '.tar.gz' : 'archive.tar.gz' });
            }}><Archive size={15}/> Create .tar.gz</button>
          <button className="transfer" disabled={working[side] || data.directory === '.' || !selected[side].length || selected[side].some(item => item.kind !== '-' || !/\.(tar\.gz|tgz)$/i.test(item.name))}
            onClick={() => { setArchiveForm(old => old?.side === side ? null : old); archiveSelected(side, 'extract', selected[side], data.directory); }}><ArchiveRestore size={15}/> Extract .tar.gz</button>
        <button type="button" className="transfer file-info-toggle" aria-expanded={showInfo}
          aria-controls={`${infoId}-${side}`} onClick={() => setShowInfo(value => !value)}>
          <Info size={15}/> {showInfo ? 'Hide info' : 'Show info'}
        </button>
        </div>
      </div>
      {archiveForm?.side === side && archiveForm.directory === data.directory && <form className="new-folder" onSubmit={event => {
        event.preventDefault(); archiveSelected(side, 'create', archiveForm.entries, archiveForm.directory, new FormData(event.currentTarget).get('archiveName'));
      }}>
        <input key={archiveForm.name} name="archiveName" aria-label="Archive name" defaultValue={archiveForm.name} placeholder="archive.tar.gz" autoFocus required disabled={working[side]}/>
        <button disabled={working[side]}>{working[side] ? 'Creating…' : 'Create archive'}</button>
        <button type="button" disabled={working[side]} onClick={() => setArchiveForm(null)} aria-label="Cancel archive creation"><X size={15}/></button>
      </form>}
      {folderForm?.side === side && folderForm.directory === data.directory && <form className="new-folder" onSubmit={createFolder}>
        <input name="name" aria-label={title + ' new folder name'} placeholder="Folder name" autoFocus required disabled={working[side]}/>
        <button disabled={working[side]}>{working[side] ? 'Creating…' : 'Create'}</button>
        <button type="button" disabled={working[side]} onClick={() => setFolderForm(null)} aria-label="Cancel new folder"><X size={15}/></button>
      </form>}
      <p id={`${infoId}-${side}`} className="file-hint" hidden={!showInfo}>Use checkboxes or ⌘/Ctrl-click to select multiple items. Shift-click selects a range. Drag into a folder or onto the parent arrow to move within a pane. Drag between panes to copy. Double-click a folder to open.</p>
      {errors[side] && <div className="notice" role="alert">{errors[side]}</div>}
      {moveStatus[side] && <p className="file-hint" role="status">{moveStatus[side]}</p>}
      {(archiveStatus[side] || archiveWarnings[side]?.length > 0) && <div className="file-archive-feedback">
        {archiveStatus[side] && <p className="file-hint" role="status">{archiveStatus[side]}</p>}
        {archiveWarnings[side]?.map(item => <p className="file-hint file-archive-warning" role="status" key={item.name}>{item.name}: {item.message}</p>)}
        <button type="button" className="icon file-feedback-dismiss" disabled={working[side]}
          aria-label={`Clear ${side} archive messages`} title="Clear archive messages" onClick={() => {
            setArchiveStatus(old => ({ ...old, [side]: '' }));
            setArchiveWarnings(old => ({ ...old, [side]: [] }));
          }}><X size={15}/></button>
      </div>}
      <div className="file-list" onKeyDown={event => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
          event.preventDefault();
          setSelection(old => ({ ...old, [side]: { names: data.entries.map(item => item.name), anchor: sortFileEntries(data.entries)[0]?.name } }));
        } else if (event.key === 'Escape') setSelection(old => ({ ...old, [side]: null }));
      }}><table aria-label={title + ' files'}><thead><tr><th className="file-select"><input type="checkbox" aria-label={`Select all ${side} items`}
        checked={data.entries.length > 0 && selected[side].length === data.entries.length}
        ref={input => { if (input) input.indeterminate = selected[side].length > 0 && selected[side].length < data.entries.length; }}
        onChange={event => {
          const checked = event.target.checked;
          setSelection(old => ({ ...old, [side]: checked ? { names: data.entries.map(item => item.name), anchor: sortFileEntries(data.entries)[0]?.name } : null }));
        }}/></th><th>Name</th><th>Size</th><th>Modified</th></tr></thead><tbody>
        {sortFileEntries(data.entries).map(item => <tr key={item.name} aria-selected={selection[side]?.names.includes(item.name) || false}
          className={[selection[side]?.names.includes(item.name) ? 'selected' : '', dropTarget === side + ':' + join(data.directory, item.name) ? 'file-drop-target' : ''].filter(Boolean).join(' ')}
          onClick={event => select(side, item.name, event)}
          onDragOver={item.kind === 'd' ? event => dragOver(event, side, join(data.directory, item.name)) : undefined}
          onDrop={item.kind === 'd' ? event => drop(event, side, join(data.directory, item.name)) : undefined}>
          <td className="file-select" onClick={event => event.stopPropagation()}><input type="checkbox" aria-label={`Select ${item.name}`}
            checked={selection[side]?.names.includes(item.name) || false}
            onChange={event => select(side, item.name, { toggle: true, shiftKey: event.nativeEvent.shiftKey })}/></td>
          <td><button aria-pressed={selection[side]?.names.includes(item.name) || false} draggable={['-', 'd'].includes(item.kind)} onDragStart={event => {
            const items = selection[side]?.names.includes(item.name) ? selected[side].filter(item => ['-', 'd'].includes(item.kind)) : [item];
            const source = { side, items, directory: data.directory, serverId: server.id };
            activeDrag.current = source;
            event.dataTransfer.effectAllowed = 'copyMove';
            event.dataTransfer.setData('application/x-transformable-' + side, JSON.stringify(source));
            if (!selection[side]?.names.includes(item.name)) select(side, item.name);
          }} onDragEnd={() => { activeDrag.current = null; setDropTarget(''); }}
          onDoubleClick={() => { if (item.kind === 'd') list(side, join(data.directory, item.name)); }}
          onKeyDown={event => { if (item.kind === 'd' && event.key === 'Enter') { event.preventDefault(); list(side, join(data.directory, item.name)); } }}>
            {item.kind === 'd' && <Folder size={15}/>} {item.name}</button></td>
          <td>{item.kind === '-' && Number.isFinite(item.size)
            ? item.size > 0 && item.size < 10_000 ? '<0.01 MB' : `${(item.size / 1_000_000).toFixed(2)} MB`
            : '—'}</td><td>{formatFileModified(item.modified)}</td>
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
          <span>{item.percent === undefined ? 'Preparing…' : `${item.percent}%${item.speed ? ' · ' + item.speed : ''}`}</span>
        </div>}
        {active && item.file && <div className="transfer-file">{item.file}</div>}
      </article>;
    }) : <p>No transfers</p>}</div>
  </section>;
}

function Fleet({ servers, profiles, runs, project, projectOwner, showError, login, renderRunTerminal }) {
  const [selected, setSelected] = useState([]);
  const [running, setRunning] = useState(false);
  const [check, setCheck] = useState('');
  async function start() {
    setRunning(true);
    try { await request('batch', { ids: project ? [project] : selected }); }
    catch (error) { showError(error); }
    finally { setRunning(false); }
  }
  return <section className="fleet">
    <h1>{project ? 'Server updates' : 'Fleet updates'}</h1>
    {!servers.length ? <div className="tool-empty"><Server size={32}/><p>Connect an account to load your servers.</p><button className="primary" onClick={login}>Connect {appName}</button></div> : <>
      <div className="fleet-actions">
        <button className="primary" disabled={running || (project ? !profiles[project] : !selected.length)} onClick={start}>Run preflight</button>
        <button onClick={() => request('stopBatch').catch(showError)}>Stop starting updates</button>
        {project && <button onClick={() => request('recheck', { id: project }).then(setCheck).catch(showError)}>Recheck</button>}</div>
      {check && <TerminalOutput source={check}/>}
      <table><thead><tr><th>Server</th><th>Ubuntu</th><th>SSH</th><th>Saved report</th></tr></thead><tbody>{servers.map(item => <tr key={item.id}>
        <td><label>{!project && <input type="checkbox" disabled={!profiles[item.id]} checked={selected.includes(item.id)} onChange={event => setSelected(old => event.target.checked ? [...old,item.id] : old.filter(id => id !== item.id))}/>} {item.title}</label></td>
        <td>{item.ubuntu_version || '—'}</td><td>{profiles[item.id] ? 'Profile set' : 'Setup required'}</td><td>{item.last_update_check_at || '—'}</td></tr>)}</tbody></table>
    </>}
    <UpdateRunHistory runs={runs} project={project} projectOwner={projectOwner} renderRunTerminal={renderRunTerminal}/>
  </section>;
}

function UpdateRunHistory({ runs, project, projectOwner, renderRunTerminal }) {
  const [logs, setLogs] = useState([]);
  const matches = row => !project || row.id === project && (isLocalId(project) || row.owner === projectOwner);
  const visibleRuns = runs.filter(run => run.rows.some(matches));
  return <div className="update-run-history">
    <h2>Run history</h2>
    {!visibleRuns.length && <p className="muted">No update runs yet.</p>}
    {visibleRuns.map(run => <div className="run" key={run.id}><b>{new Date(run.started).toLocaleString()}</b>
      <div className="run-rows">{run.rows.filter(matches).map(row => {
        const key = run.id + (row.key || row.id);
        return <div key={key}>
          <button type="button" className={logs.includes(key) ? 'selected' : ''} onClick={() => setLogs(old => old.includes(key) ? old.filter(id => id !== key) : [...old,key])}>{row.title}<span>{row.phase}</span></button>
          {renderRunTerminal(run.id, row.id, row.owner, row.phase, row.log)}
        </div>;
      })}</div>
      <div className="logs">{run.rows.filter(row => matches(row) && logs.includes(run.id + (row.key || row.id))).map(row => <div key={row.key || row.id}><b>{row.title}</b><TerminalOutput source={row.log || 'Waiting for output…'}/></div>)}</div>
    </div>)}
  </div>;
}

// Load every terminal face before xterm measures cells or caches glyphs.
Promise.all([
  document.fonts.load('400 14px "Meslo Terminal"'),
  document.fonts.load('700 14px "Meslo Terminal"'),
  document.fonts.load('italic 400 14px "Meslo Terminal"'),
  document.fonts.load('italic 700 14px "Meslo Terminal"'),
]).catch(error => console.warn('Could not load the bundled terminal font; using a system fallback.', error))
  .finally(() => createRoot(document.getElementById('root')).render(<App/>));

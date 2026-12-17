/* Acesso com e-mail e senha (Supabase Auth) para o Portal fiscal e a Plataforma de Planejamento.
   - window.acesso: sessão, perfil, sair, exigir login num módulo.
   - acesso.instalarClaude(): faz a Plataforma (feita como artifact do Claude) usar o Supabase no lugar do
     banco, do usuário e dos downloads do Claude, sem mudar o código das telas. */
(function () {
  'use strict';
  var SB_URL = 'https://nbeitiyepiiwahoephbh.supabase.co';
  var SB_KEY = 'sb_publishable_Z5yTVUJQpQpLieANsA22Yw_TiGylWiP';   // chave pública (publishable): só funciona com login e com as regras do banco
  var RAIZ = (document.currentScript && document.currentScript.src) ? document.currentScript.src.replace(/acesso\.js(\?.*)?$/, '') : './';
  var sb = window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'pmm-acesso' } });
  var perfilP = null;

  function sessao() { return sb.auth.getSession().then(function (r) { return r.data && r.data.session; }); }
  function perfil(forcar) {
    if (perfilP && !forcar) return perfilP;
    perfilP = sessao().then(function (s) {
      if (!s) return null;
      return sb.from('plat_perfis').select('user_id,nome,email,papel,ativo,modulos').eq('user_id', s.user.id).maybeSingle()
        .then(function (r) { if (r.error) throw r.error; return r.data; });
    });
    perfilP.catch(function () { perfilP = null; });
    return perfilP;
  }
  function irEntrada(motivo) {
    var u = RAIZ + 'index.html?volta=' + encodeURIComponent(location.pathname + location.search + location.hash) + (motivo ? '&motivo=' + encodeURIComponent(motivo) : '');
    location.replace(u);
  }
  // usado pelas páginas dos módulos: sem login (ou sem acesso ao módulo) volta para a página de entrada
  function exigir(modulo) {
    return sessao().then(function (s) {
      if (!s) { irEntrada(); return new Promise(function () {}); }
      return perfil().then(function (p) {
        if (!p || !p.ativo) { irEntrada('inativo'); return new Promise(function () {}); }
        if (modulo && p.modulos && p.modulos.indexOf(modulo) < 0) { irEntrada('modulo'); return new Promise(function () {}); }
        return p;
      }, function () { irEntrada('erro'); return new Promise(function () {}); });
    });
  }
  function sair() { return limparCache().then(function () { return sb.auth.signOut().catch(function () {}); }).then(function () { perfilP = null; location.replace(RAIZ + 'index.html'); }); }
  sb.auth.onAuthStateChange(function (ev) { if (ev === 'SIGNED_OUT') perfilP = null; });

  // ---------- arquivos de dados (gzip + base64 na tabela plat_arquivos) ----------
  var arqCache = {};
  function lerArquivo(nome) {
    if (arqCache[nome]) return arqCache[nome];
    arqCache[nome] = sb.from('plat_arquivos').select('gz').eq('nome', nome).maybeSingle().then(function (r) {
      if (r.error) throw r.error;
      if (!r.data) throw new Error('arquivo não encontrado: ' + nome);
      var bin = atob(r.data.gz), u8 = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    });
    arqCache[nome].catch(function () { delete arqCache[nome]; });
    return arqCache[nome];
  }

  // ---------- dados do portal fiscal e do Painel do Gestor (tabela portal_arquivos), com cópia no navegador ----------
  // a cópia (IndexedDB) evita baixar de novo o que não mudou; é apagada ao sair
  function idb() {
    return new Promise(function (ok) {
      try { var r = indexedDB.open('pmm-acesso', 1); r.onupgradeneeded = function () { r.result.createObjectStore('arq'); }; r.onsuccess = function () { ok(r.result); }; r.onerror = function () { ok(null); }; }
      catch (e) { ok(null); }
    });
  }
  function idbOp(db, modo, f) {
    return new Promise(function (ok) {
      if (!db) return ok(null);
      try { var tx = db.transaction('arq', modo), q = f(tx.objectStore('arq')); tx.oncomplete = function () { ok(q && q.result); }; tx.onerror = tx.onabort = function () { ok(null); }; }
      catch (e) { ok(null); }
    });
  }
  function limparCache() { return idb().then(function (db) { return idbOp(db, 'readwrite', function (st) { return st.clear(); }); }).catch(function () {}); }
  function gunzipB64(b64) {
    var bin = atob(b64), u8 = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  }
  // devolve { nome: texto } (null para o que ainda não existe no banco)
  function lerPortal(nomes) {
    return sb.from('portal_arquivos').select('nome,atualizado').in('nome', nomes).then(function (r) {
      if (r.error) throw r.error;
      var meta = {}; (r.data || []).forEach(function (x) { meta[x.nome] = x.atualizado; });
      return idb().then(function (db) {
        return Promise.all(nomes.map(function (n) {
          if (!meta[n]) return null;
          return idbOp(db, 'readonly', function (st) { return st.get('p:' + n); }).then(function (c) {
            if (c && c.atualizado === meta[n]) return c.txt;
            return sb.from('portal_arquivos').select('gz,atualizado').eq('nome', n).maybeSingle().then(function (rr) {
              if (rr.error) throw rr.error; if (!rr.data) return null;
              return gunzipB64(rr.data.gz).then(function (txt) { return idbOp(db, 'readwrite', function (st) { return st.put({ atualizado: rr.data.atualizado, txt: txt }, 'p:' + n); }).then(function () { return txt; }); });
            });
          });
        }));
      }).then(function (arr) { var o = {}; nomes.forEach(function (n, i) { o[n] = arr[i]; }); return o; });
    });
  }

  // ---------- banco no formato coleção/documento (o mesmo que a Plataforma usa no Claude) ----------
  function erroBanco(e) {
    var x = new Error((e && e.message) || 'erro no banco');
    x.code = e && (e.code === '42501' || /row-level security|permission/i.test(e.message || '')) ? 'invalid_argument' : 'unavailable';
    return x;
  }
  function novoId() {
    var a = new Uint8Array(12); crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }
  function criarDb() {
    var ouvintes = {}, pend = {}, canal = null;
    function lerCol(col, filtro) {
      var out = [];
      function pag(de) {
        var q = sb.from('plat_docs').select('id,data').eq('col', col);
        if (filtro) q = q.filter('data->>' + filtro[0], 'eq', String(filtro[1]));
        return q.order('id').range(de, de + 999).then(function (r) {
          if (r.error) throw erroBanco(r.error);
          out = out.concat(r.data);
          return r.data.length === 1000 ? pag(de + 1000) : out;
        });
      }
      return pag(0);
    }
    function foto(rows) {
      var docs = rows.map(function (r) { return { id: r.id, exists: true, data: function () { return r.data; } }; });
      return { docs: docs, size: docs.length, empty: !docs.length, forEach: function (f) { docs.forEach(f); } };
    }
    function recarregar(col) {
      var L = ouvintes[col]; if (!L || !L.length) return;
      lerCol(col).then(function (rows) { var s = foto(rows); L.slice().forEach(function (o) { try { o[0](s); } catch (e) { console.error(e); } }); },
        function (e) { L.slice().forEach(function (o) { if (o[1]) o[1](e); }); });
    }
    function agendar(col) { if (!ouvintes[col]) return; clearTimeout(pend[col]); pend[col] = setTimeout(function () { recarregar(col); }, 200); }
    function ligarCanal() {
      if (canal) return;
      canal = sb.channel('plat_docs_' + novoId()).on('postgres_changes', { event: '*', schema: 'public', table: 'plat_docs' }, function (p) {
        var col = (p.new && p.new.col) || (p.old && p.old.col); if (col) agendar(col);
      }).subscribe();
    }
    function docRef(col, id) {
      return {
        id: id,
        get: function () {
          return sb.from('plat_docs').select('data').eq('col', col).eq('id', id).maybeSingle().then(function (r) {
            if (r.error) throw erroBanco(r.error);
            return { id: id, exists: !!r.data, data: function () { return r.data ? r.data.data : undefined; } };
          });
        },
        set: function (data) {
          return sb.from('plat_docs').upsert({ col: col, id: id, data: data }).then(function (r) { if (r.error) throw erroBanco(r.error); agendar(col); });
        },
        update: function (patch) {
          return this.get().then(function (d) {
            if (!d.exists) { var e = new Error('documento não encontrado'); e.code = 'not_found'; throw e; }
            var novo = Object.assign({}, d.data(), patch);
            return sb.from('plat_docs').update({ data: novo }).eq('col', col).eq('id', id).then(function (r) { if (r.error) throw erroBanco(r.error); agendar(col); });
          });
        },
        delete: function () {
          return sb.from('plat_docs').delete().eq('col', col).eq('id', id).then(function (r) { if (r.error) throw erroBanco(r.error); agendar(col); });
        }
      };
    }
    function colRef(col, filtro) {
      return {
        doc: function (id) { return docRef(col, String(id)); },
        add: function (data) {
          var id = novoId();
          return sb.from('plat_docs').insert({ col: col, id: id, data: data }).then(function (r) { if (r.error) throw erroBanco(r.error); agendar(col); return docRef(col, id); });
        },
        where: function (campo, op, valor) {
          if (op !== '==') throw new Error('filtro não suportado: ' + op);
          return colRef(col, [campo, valor]);
        },
        get: function () { return lerCol(col, filtro).then(foto); },
        onSnapshot: function (cb, erro) {
          (ouvintes[col] = ouvintes[col] || []).push([cb, erro]); ligarCanal();
          var o = ouvintes[col][ouvintes[col].length - 1];
          recarregar(col);
          return function () { var L = ouvintes[col] || [], i = L.indexOf(o); if (i >= 0) L.splice(i, 1); };
        }
      };
    }
    return { collection: function (c) { return colRef(String(c)); }, doc: function (p) { var s = String(p).split('/'); return docRef(s[0], s[1]); } };
  }

  // ---------- usuário e downloads ----------
  function criarUser() {
    var nomes = {};
    return {
      id: function () { return sessao().then(function (s) { return s ? s.user.id : null; }); },
      me: function () { return perfil().then(function (p) { return { id: p && p.user_id, name: (p && p.nome) || '' }; }); },
      can: function () { return perfil().then(function (p) { return !!(p && p.ativo); }); },
      canEdit: function () { return perfil().then(function (p) { return !!(p && (p.papel === 'admin' || p.papel === 'equipe')); }); },
      isOwner: function () { return perfil().then(function (p) { return !!(p && p.papel === 'admin'); }); },
      profiles: function (ids) {
        var falta = (ids || []).filter(function (i) { return !(i in nomes) && /^[0-9a-f-]{36}$/i.test(i); });
        var p = falta.length ? sb.rpc('plat_nomes', { ids: falta }).then(function (r) {   /* só os nomes; e-mails e perfis dos outros não são lidos (17/12/2026) */
          (r.data || []).forEach(function (x) { nomes[x.user_id] = x.nome; }); falta.forEach(function (i) { if (!(i in nomes)) nomes[i] = ''; });
        }) : Promise.resolve();
        return p.then(function () { var o = {}; (ids || []).forEach(function (i) { o[i] = { id: i, name: nomes[i] || '' }; }); return o; });
      }
    };
  }
  var downloads = {
    save: function (o) {
      var blob = o.data instanceof Blob ? o.data : new Blob([o.data]);
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = o.filename || 'arquivo';
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
      return Promise.resolve({ saved: true });
    }
  };

  // a Plataforma chama claude.use('db' | 'user' | 'downloads') e busca seus arquivos de dados por fetch
  function instalarClaude(arquivos) {
    var db = null, user = null;
    window.claude = {
      use: function (nome) {
        if (nome === 'db') return perfil().then(function (p) { return p && p.ativo ? (db = db || criarDb()) : null; });
        if (nome === 'user') return perfil().then(function (p) { return p ? (user = user || criarUser()) : null; });
        if (nome === 'downloads') return Promise.resolve(downloads);
        return Promise.resolve(null);
      }
    };
    var fetchOrig = window.fetch.bind(window), lista = arquivos || [];
    window.fetch = function (u, o) {
      var nome = typeof u === 'string' ? u.replace(/^\.\//, '').split('?')[0] : null;
      if (nome && lista.indexOf(nome) >= 0) return lerArquivo(nome).then(function (t) { return new Response(t, { status: 200, headers: { 'Content-Type': 'application/json' } }); });
      return fetchOrig(u, o);
    };
  }

  window.acesso = { sb: sb, sessao: sessao, perfil: perfil, exigir: exigir, sair: sair, raiz: RAIZ, lerArquivo: lerArquivo, lerPortal: lerPortal, gunzipB64: gunzipB64, instalarClaude: instalarClaude };
})();

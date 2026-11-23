-- Reads the site's string and works out who plays whom. No WoW API in this file.
local _, ns = ...
local Bracket = {}
ns.Bracket = Bracket

local function split(s, sep)
    local out, from = {}, 1
    while true do
        local at = s:find(sep, from, true)
        if not at then
            out[#out + 1] = s:sub(from)
            return out
        end
        out[#out + 1] = s:sub(from, at - 1)
        from = at + 1
    end
end

local function decode(s)
    s = s:gsub("%%(%x%x)", function(h) return string.char(tonumber(h, 16)) end)
    -- "|" is WoW's escape character and breaks chat messages.
    return (s:gsub("[|%c]", ""))
end

local function checksum(s)
    local h = 7
    for i = 1, #s do h = (h * 31 + s:byte(i)) % 65521 end
    return h
end

-- Returns the event, or nil and a plain reason.
function Bracket.Parse(code)
    code = (code or ""):gsub("%s+", "")
    local body, sum = code:match("^(.*):(%d+)$")
    if not body or body:sub(1, 5) ~= "DFC1:" then
        return nil, "That is not a bracket string."
    end
    if checksum(body) ~= tonumber(sum) then
        return nil, "The string is incomplete. Copy it again."
    end
    local part = split(body, ":")
    if #part ~= 6 then return nil, "That is not a bracket string." end

    local ev = { zac = part[2] == "Z", reset = part[3] == "1", players = {}, matches = {}, results = {}, order = {} }
    for i, raw in ipairs(split(part[4], ";")) do
        local shield = raw:sub(1, 1) == "+"
        ev.players[i] = { name = decode(shield and raw:sub(2) or raw), shield = shield }
    end
    if #ev.players < 2 then return nil, "It needs at least two players." end

    for i, raw in ipairs(split(part[5], ";")) do
        local f = split(raw, ".")
        local src = {}
        for j = 1, 2 do
            local kind, n = (f[j + 1] or ""):match("^([swl])(%d+)$")
            n = tonumber(n)
            -- A match may only be fed by earlier ones.
            if not kind or (kind ~= "s" and (n < 1 or n >= i)) then
                return nil, "The string is damaged. Copy it again."
            end
            src[j] = { kind = kind, n = n }
        end
        ev.matches[i] = { label = decode(f[1]), src = src }
    end
    for _, raw in ipairs(split(part[6], ";")) do
        local m, w = raw:match("^(%d+)%.(%d+)$")
        if m then
            m, w = tonumber(m), tonumber(w)
            ev.results[m] = w
            ev.order[#ev.order + 1] = m
        end
    end
    return ev
end

function Bracket.HasLife(ev, seed)
    return not ev.zac or ev.players[seed].shield
end

-- A slot is { p = seed }, { empty = true } or { pot = { seed = true } }.
local EMPTY = { empty = true }

local function pend(pot)
    if next(pot) then return { pot = pot } end
    return EMPTY
end

local function addTo(pot, slot)
    if slot.p then pot[slot.p] = true end
    if slot.pot then for s in pairs(slot.pot) do pot[s] = true end end
end

local function resolve(ev, m, i)
    local a, b = m.a, m.b
    m.index = i
    if a.empty or b.empty then
        m.kind = "bye"
        m.win = a.empty and b or a
        m.lose = EMPTY
        return
    end
    m.kind = "match"
    m.ready = a.p ~= nil and b.p ~= nil
    local w = ev.results[i]
    if m.ready and (w == a.p or w == b.p) then
        m.winner = w
        m.loser = w == a.p and b.p or a.p
        m.win = { p = m.winner }
        m.lose = Bracket.HasLife(ev, m.loser) and { p = m.loser } or EMPTY
        return
    end
    local pot, lives = {}, {}
    addTo(pot, a)
    addTo(pot, b)
    for s in pairs(pot) do
        if Bracket.HasLife(ev, s) then lives[s] = true end
    end
    m.win, m.lose = pend(pot), pend(lives)
end

-- Returns the resolved match list and the champion's seed (or nil).
function Bracket.Compute(ev)
    local list = {}
    for i, def in ipairs(ev.matches) do
        local m = { label = def.label }
        local slot = {}
        for j = 1, 2 do
            local s = def.src[j]
            if s.kind == "s" then
                slot[j] = ev.players[s.n] and { p = s.n } or EMPTY
            elseif s.kind == "w" then
                slot[j] = list[s.n].win
            else
                slot[j] = list[s.n].lose
            end
        end
        m.a, m.b = slot[1], slot[2]
        resolve(ev, m, i)
        list[i] = m
    end

    local final = list[#list]
    -- The winners bracket finalist has not lost yet, so a remaining life buys a decider.
    if final.winner and ev.reset and final.winner == final.b.p and Bracket.HasLife(ev, final.loser) then
        local m = { label = "Final Reset", a = final.a, b = final.b }
        resolve(ev, m, #list + 1)
        list[#list + 1] = m
        final.forcedReset = true
        final = m
    end
    return list, final.win.p
end

function Bracket.NextReady(list, after)
    local first
    for i, m in ipairs(list) do
        if m.ready and not m.winner then
            first = first or i
            if i > (after or 0) then return i end
        end
    end
    return first
end

-- Deathroll rules. Talks to the game only through ns.Say, ns.Yell, ns.Changed and ns.Now.
local _, ns = ...
local Bracket = ns.Bracket
local Ref = {}
ns.Ref = Ref

local lower = string.utf8lower or string.lower
local MOD_GAP = 2 -- seconds between warnings to the same player

-- db = { event, active = { m, a, b, turn, max, rolls }, selected, start }
local db, list, champion
local warned = {}

local function refresh()
    list, champion = nil, nil
    if db.event then list, champion = Bracket.Compute(db.event) end
end

local function name(seed) return db.event.players[seed].name end
ns.PlayerName = name

function Ref.Init(saved)
    db = saved
    refresh()
    local a = db.active
    if a and not (list and list[a.m] and list[a.m].ready and not list[a.m].winner) then db.active = nil end
    if db.selected and not (list and list[db.selected]) then db.selected = nil end
end

function Ref.State() return db, list, champion end

function Ref.Import(code)
    local ev, why = Bracket.Parse(code)
    if not ev then return nil, why end
    local seen, short, odd = {}, {}, {}
    for _, p in ipairs(ev.players) do
        local k = lower(p.name)
        if seen[k] then return nil, "Two players are called " .. p.name .. ". Add -Realm to tell them apart." end
        seen[k] = true
        -- A bare name matches any realm, so "Zac" beside "Zac-Area52" is ambiguous.
        local base, bare = k:match("^[^-]*"), not k:find("-", 1, true)
        if short[base] and (bare or short[base].bare) then
            return nil, "Add -Realm to both players called " .. p.name:match("^[^-]*") .. "."
        end
        short[base] = { bare = bare }
        if p.name == "" or p.name:find("[%s%d]") then odd[#odd + 1] = p.name end
    end
    db.event, db.active = ev, nil
    refresh()
    db.selected = Bracket.NextReady(list)
    ns.Changed()
    return true, odd
end

-- "Zac" matches Zac from any realm; "Zac-Area52" only matches that realm.
function Ref.SameName(entrant, roller, myRealm)
    local e, full = lower(entrant), lower(roller)
    if e:find("-", 1, true) then
        if not full:find("-", 1, true) then full = full .. "-" .. lower(myRealm or "") end
        return e:gsub("[%s']", "") == full:gsub("[%s']", "")
    end
    return e == full:match("^[^-]+")
end

function Ref.Select(i)
    local m = list and list[i]
    if db.active or not m or not m.ready or m.winner then return end
    db.selected = i
    ns.Changed()
end

function Ref.Start()
    local m = list and list[db.selected or 0]
    if not m or not m.ready or m.winner then return end
    local max = db.start
    -- No turn yet: whoever makes the first valid roll goes first.
    db.active = { m = db.selected, a = m.a.p, b = m.b.p, max = max, rolls = 0 }
    warned = {}
    ns.Say(("%s: %s vs %s. Either player start: /roll %d"):format(m.label, name(m.a.p), name(m.b.p), max))
    ns.Changed()
end

function Ref.Stop()
    if not db.active then return end
    db.active = nil
    ns.Say("Match stopped. Rolls do not count.")
    ns.Changed()
end

local function finish(i, winner, how)
    local ev = db.event
    db.active = nil
    ev.results[i] = winner
    ev.order[#ev.order + 1] = i
    refresh()
    local m = list[i]
    local fate = " is out."
    if m.forcedReset then
        fate = " still has a life. One more match!"
    elseif m.lose.p and i < #ev.matches then
        fate = " drops to the losers bracket."
    end
    ns.Say(("%s%s wins! %s%s"):format(how or "", name(winner), name(m.loser), fate))
    if champion then
        db.selected = nil
        ns.Say(name(champion) .. " is the champion!")
    else
        db.selected = Bracket.NextReady(list, i)
        local nx = list[db.selected or 0]
        if nx then ns.Say(("Next up: %s vs %s."):format(name(nx.a.p), name(nx.b.p))) end
    end
    ns.Changed(true)
end

-- For no-shows and forfeits. side is 1 or 2.
function Ref.Award(side)
    local i = db.active and db.active.m or db.selected
    local m = list and list[i or 0]
    if not m or not m.ready or m.winner then return end
    finish(i, side == 1 and m.a.p or m.b.p)
end

-- Newest first, so nothing later can depend on what is being undone.
function Ref.Undo()
    local ev = db.event
    if not ev or #ev.order == 0 then return end
    local i = table.remove(ev.order)
    ev.results[i] = nil
    db.active = nil
    refresh()
    db.selected = i
    ns.Say(("%s result undone."):format(list[i].label))
    ns.Changed()
end

function Ref.Skip()
    if not list or db.active then return end
    db.selected = Bracket.NextReady(list, db.selected)
    ns.Changed()
end

local function warn(who, text)
    local now = ns.Now()
    if warned[who] and now - warned[who] < MOD_GAP then return end
    warned[who] = now
    ns.Yell(text)
end

function Ref.OnRoll(roller, value, lo, hi, myRealm)
    local act = db.active
    if not act then return end
    local seeds = { act.a, act.b }
    local side
    for s = 1, 2 do
        if Ref.SameName(name(seeds[s]), roller, myRealm) then side = s end
    end
    -- Only the expected player counts. Before the first roll, that is either of them.
    if not side or (act.turn and side ~= act.turn) then return end

    local me, other = name(seeds[side]), name(seeds[3 - side])
    if lo ~= 1 or hi ~= act.max then
        warn(seeds[side], ("Bad roll, %s. Use /roll %d"):format(me, act.max))
        return
    end

    act.rolls = act.rolls + 1
    if value == 1 then
        finish(act.m, seeds[3 - side], me .. " rolled 1. ")
        return
    end
    act.max = value
    act.turn = 3 - side
    ns.Say(("%s rolled %d. %s: /roll %d"):format(me, value, other, value))
    ns.Changed()
end

-- Turns the client's own "%s rolls %d (%d-%d)" text into a parser, any language.
function Ref.RollParser(fmt)
    local order, n = {}, 0
    local p = fmt:gsub("%%(%d*)%$?([sd])", function(pos, kind)
        n = n + 1
        order[n] = tonumber(pos) or n
        return kind == "s" and "\1" or "\2"
    end)
    p = p:gsub("[%^%$%(%)%%%.%[%]%*%+%-%?]", "%%%0")
    p = "^" .. p:gsub("\1", "(.+)"):gsub("\2", "(%%d+)") .. "$"
    return function(msg)
        local got = { msg:match(p) }
        if #got ~= 4 then return end
        local out = {}
        for i = 1, 4 do out[order[i]] = got[i] end
        return out[1], tonumber(out[2]), tonumber(out[3]), tonumber(out[4])
    end
end

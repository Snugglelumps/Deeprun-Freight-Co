-- Window, chat and events.
local ADDON, ns = ...
local Ref = ns.Ref

local AUTO_DELAY = 5
local CHANNELS = { "AUTO", "RAID_WARNING", "GUILD", "OFF" }
local CHANNEL_TEXT = { AUTO = "Party / Raid", RAID_WARNING = "Raid warning", GUILD = "Guild", OFF = "Only me" }

local function printMe(text) print("|cffe0a94aDeeprun:|r " .. text) end

---------------------------------------------------------------- chat
-- Warnings use the loudest channel the game allows without a click: raid warning,
-- then yell (instances only), then the normal channel. Outdoors, SAY and YELL need
-- a real click, hence the "Yell warning" button.
local function canRaidWarn()
    return IsInRaid() and (UnitIsGroupLeader("player") or UnitIsGroupAssistant("player"))
end

local function channel()
    local want = DeeprunDeathrollDB.channel
    if want == "OFF" then return end
    if want == "GUILD" then return IsInGuild() and "GUILD" or nil end
    if want == "RAID_WARNING" and canRaidWarn() then
        return "RAID_WARNING"
    end
    if IsInGroup(LE_PARTY_CATEGORY_INSTANCE) then return "INSTANCE_CHAT" end
    if IsInRaid() then return "RAID" end
    if IsInGroup() then return "PARTY" end
end

local parts = {}
local queue, sending = {}, false

local function warningChannel()
    if DeeprunDeathrollDB.channel ~= "OFF" then
        if canRaidWarn() then return "RAID_WARNING" end
        if IsInInstance() then return "YELL" end
    end
    return channel()
end


local function send(text, yell)
    local chan
    if yell then chan = warningChannel() else chan = channel() end
    local locked = C_ChatInfo and C_ChatInfo.InChatMessagingLockdown and C_ChatInfo.InChatMessagingLockdown()
    if not chan or locked then
        printMe(text)
        return
    end
    local f = C_ChatInfo and C_ChatInfo.SendChatMessage or SendChatMessage
    f(text, chan)
end

local function pump()
    local line = table.remove(queue, 1)
    if not line then
        sending = false
        return
    end
    sending = true
    C_Timer.After(0.4, pump) -- first, so a failed send cannot stall the queue
    -- A blocked chat line must never interrupt the refereeing.
    if not pcall(send, line.text, line.yell) then printMe("(chat blocked) " .. line.text) end
end

function ns.Say(text)
    queue[#queue + 1] = { text = text }
    if not sending then pump() end
end

local lastWarning

function ns.Yell(text)
    lastWarning = text
    if parts.yell then parts.yell:Enable() end
    queue[#queue + 1] = { text = text, yell = true }
    if not sending then pump() end
end

ns.Now = GetTime

---------------------------------------------------------------- window
local win, rows = nil, {}
local importBox
local autoToken = 0

local function button(parent, text, w, fn)
    local b = CreateFrame("Button", nil, parent, "UIPanelButtonTemplate")
    b:SetSize(w, 24)
    b:SetText(text)
    b:SetScript("OnClick", fn)
    return b
end

local function slotText(slot)
    if slot.p then
        local p = DeeprunDeathrollDB.event.players[slot.p]
        return p.name .. ((DeeprunDeathrollDB.event.zac and p.shield) and " |cff6fe6ff+|r" or "")
    end
    return "|cff808080waiting|r"
end

local function drawRows(db, list)
    local y, used = 0, 0
    for i, m in ipairs(list or {}) do
        if m.kind == "match" then
            used = used + 1
            local row = rows[used]
            if not row then
                row = CreateFrame("Button", nil, parts.content)
                row:SetSize(500, 20)
                row.text = row:CreateFontString(nil, "OVERLAY", "GameFontHighlight")
                row.text:SetPoint("LEFT", 6, 0)
                row.text:SetWidth(490)
                row.text:SetJustifyH("LEFT")
                row.text:SetWordWrap(false)
                row.bg = row:CreateTexture(nil, "BACKGROUND")
                row.bg:SetAllPoints()
                row:SetScript("OnClick", function(self) Ref.Select(self.match) end)
                rows[used] = row
            end
            row.match = i
            row:SetPoint("TOPLEFT", 0, -y)
            local pair = slotText(m.a) .. "  vs  " .. slotText(m.b)
            local tail = ""
            if m.winner then
                tail = "   |cff69dc97" .. ns.PlayerName(m.winner) .. " won|r"
            elseif db.active and db.active.m == i then
                tail = "   |cfff8dd9cplaying|r"
            elseif m.ready then
                tail = "   |cfff8dd9cready|r"
            end
            row.text:SetText("|cffe0a94a" .. m.label .. "|r   " .. pair .. tail)
            if db.selected == i then
                row.bg:SetColorTexture(0.88, 0.66, 0.29, 0.25)
            else
                row.bg:SetColorTexture(0, 0, 0, used % 2 == 0 and 0.25 or 0)
            end
            row:Show()
            y = y + 20
        end
    end
    for i = used + 1, #rows do rows[i]:Hide() end
    parts.content:SetHeight(math.max(y, 1))
end

local function draw()
    if not win or not win:IsShown() then return end
    local db, list, champion = Ref.State()
    drawRows(db, list)

    local act = db.active
    local m = list and list[act and act.m or db.selected or 0]
    if not db.event then
        parts.status:SetText("Copy the addon string from the site, then press Import.")
    elseif champion then
        parts.status:SetText("|cfff8dd9c" .. ns.PlayerName(champion) .. " is the champion!|r")
    elseif act then
        parts.status:SetText(("|cffe0a94a%s|r   %s rolls next:  |cfff8dd9c/roll %d|r"):format(
            m.label, act.turn and ns.PlayerName(act.turn == 1 and act.a or act.b) or "Either player", act.max))
    elseif m then
        parts.status:SetText(("Next: |cffe0a94a%s|r   %s vs %s"):format(m.label, slotText(m.a), slotText(m.b)))
    else
        parts.status:SetText("Pick a match.")
    end

    local playable = m ~= nil and m.ready and not m.winner
    parts.start:SetText(act and "Stop match" or "Start match")
    parts.start:SetEnabled(playable)
    parts.skip:SetEnabled(playable and not act)
    parts.winA:SetEnabled(playable)
    parts.winB:SetEnabled(playable)
    parts.winA:SetText(playable and ns.PlayerName(m.a.p) .. " wins" or "-")
    parts.winB:SetText(playable and ns.PlayerName(m.b.p) .. " wins" or "-")
    parts.undo:SetEnabled(db.event ~= nil and #db.event.order > 0)
    parts.chan:SetText("Chat: " .. CHANNEL_TEXT[db.channel])
    parts.auto:SetChecked(db.auto)
    if not parts.startBox:HasFocus() then parts.startBox:SetText(tostring(db.start)) end
end

-- finished is true when a match was just decided.
function ns.Changed(finished)
    autoToken = autoToken + 1
    local db, _, champion = Ref.State()
    if finished and db.auto and db.selected and not champion then
        local token, want = autoToken, db.selected
        C_Timer.After(AUTO_DELAY, function()
            if token == autoToken and db.auto and not db.active and db.selected == want then Ref.Start() end
        end)
    end
    draw()
end

StaticPopupDialogs["DEEPRUN_REPLACE"] = {
    text = "Replace the current bracket? Results only saved in the addon are lost.",
    button1 = YES, button2 = CANCEL,
    OnAccept = function() ns.ShowImport() end,
    timeout = 0, whileDead = true, hideOnEscape = true,
}

function ns.ShowImport()
    if not importBox then
        local f = CreateFrame("Frame", "DeeprunDeathrollImport", UIParent, "BasicFrameTemplateWithInset")
        f:SetSize(440, 200)
        f:SetPoint("CENTER")
        f:SetFrameStrata("DIALOG")
        f:EnableMouse(true)
        tinsert(UISpecialFrames, "DeeprunDeathrollImport")
        local t = f:CreateFontString(nil, "OVERLAY", "GameFontHighlight")
        t:SetPoint("TOP", 0, -5)
        t:SetText("Paste the addon string")
        local sc = CreateFrame("ScrollFrame", nil, f, "UIPanelScrollFrameTemplate")
        sc:SetPoint("TOPLEFT", 14, -34)
        sc:SetPoint("BOTTOMRIGHT", -34, 66)
        local e = CreateFrame("EditBox", nil, sc)
        e:SetMultiLine(true)
        e:SetAutoFocus(false)
        e:SetMaxLetters(0)
        e:SetFontObject(ChatFontNormal)
        e:SetWidth(380)
        e:SetScript("OnEscapePressed", function() f:Hide() end)
        sc:SetScrollChild(e)
        sc:SetScript("OnMouseDown", function() e:SetFocus() end)
        f.edit = e
        f.err = f:CreateFontString(nil, "OVERLAY", "GameFontRed")
        f.err:SetPoint("BOTTOMLEFT", 16, 42)
        f.err:SetWidth(400)
        f.err:SetJustifyH("LEFT")
        local ok = button(f, "Import", 110, function()
            local done, info = Ref.Import(e:GetText())
            if not done then
                f.err:SetText(info)
                return
            end
            f:Hide()
            printMe("Bracket loaded.")
            if #info > 0 then
                printMe("Not character names, so their rolls cannot be matched: " .. table.concat(info, ", "))
            end
        end)
        ok:SetPoint("BOTTOM", 0, 14)
        importBox = f
    end
    importBox.err:SetText("")
    importBox.edit:SetText("")
    importBox:Show()
    importBox.edit:SetFocus()
end

local function build()
    win = CreateFrame("Frame", "DeeprunDeathrollFrame", UIParent, "BasicFrameTemplateWithInset")
    win:SetSize(560, 460)
    win:SetPoint("CENTER")
    win:SetMovable(true)
    win:SetClampedToScreen(true)
    win:EnableMouse(true)
    win:RegisterForDrag("LeftButton")
    win:SetScript("OnDragStart", win.StartMoving)
    win:SetScript("OnDragStop", win.StopMovingOrSizing)
    win:SetScript("OnShow", draw)
    tinsert(UISpecialFrames, "DeeprunDeathrollFrame")
    win:Hide()

    local title = win:CreateFontString(nil, "OVERLAY", "GameFontHighlight")
    title:SetPoint("TOP", 0, -5)
    title:SetText("Deeprun Deathroll")

    parts.status = win:CreateFontString(nil, "OVERLAY", "GameFontNormalLarge")
    parts.status:SetPoint("TOPLEFT", 18, -38)
    parts.status:SetWidth(520)
    parts.status:SetJustifyH("LEFT")
    parts.status:SetWordWrap(false)

    local sc = CreateFrame("ScrollFrame", nil, win, "UIPanelScrollFrameTemplate")
    sc:SetPoint("TOPLEFT", 14, -66)
    sc:SetPoint("BOTTOMRIGHT", -36, 112)
    parts.content = CreateFrame("Frame", nil, sc)
    parts.content:SetSize(500, 1)
    sc:SetScrollChild(parts.content)

    parts.start = button(win, "Start match", 130, function()
        local db = Ref.State()
        if db.active then Ref.Stop() else Ref.Start() end
    end)
    parts.start:SetPoint("BOTTOMLEFT", 16, 78)
    parts.skip = button(win, "Skip", 70, function() Ref.Skip() end)
    parts.skip:SetPoint("LEFT", parts.start, "RIGHT", 6, 0)
    parts.winA = button(win, "-", 158, function() Ref.Award(1) end)
    parts.winA:SetPoint("LEFT", parts.skip, "RIGHT", 6, 0)
    parts.winB = button(win, "-", 158, function() Ref.Award(2) end)
    parts.winB:SetPoint("LEFT", parts.winA, "RIGHT", 6, 0)

    local import = button(win, "Import", 130, function()
        if Ref.State().event then StaticPopup_Show("DEEPRUN_REPLACE") else ns.ShowImport() end
    end)
    import:SetPoint("BOTTOMLEFT", 16, 46)
    parts.undo = button(win, "Undo last", 100, function() Ref.Undo() end)
    parts.undo:SetPoint("LEFT", import, "RIGHT", 6, 0)
    parts.chan = button(win, "", 180, function()
        local db = Ref.State()
        for i, c in ipairs(CHANNELS) do
            if c == db.channel then
                db.channel = CHANNELS[i % #CHANNELS + 1]
                break
            end
        end
        draw()
    end)
    parts.chan:SetPoint("LEFT", parts.undo, "RIGHT", 6, 0)

    parts.yell = button(win, "Yell warning", 100, function(self)
        if not lastWarning then return end
        pcall(C_ChatInfo and C_ChatInfo.SendChatMessage or SendChatMessage, lastWarning, "YELL") -- a real click, so allowed outdoors
        lastWarning = nil
        self:Disable()
    end)
    parts.yell:SetPoint("LEFT", parts.chan, "RIGHT", 6, 0)
    parts.yell:SetEnabled(lastWarning ~= nil)

    parts.auto = CreateFrame("CheckButton", nil, win, "UICheckButtonTemplate")
    parts.auto:SetSize(26, 26)
    parts.auto:SetPoint("BOTTOMLEFT", 14, 14)
    parts.auto:SetScript("OnClick", function(self) Ref.State().auto = self:GetChecked() and true or false end)
    local al = win:CreateFontString(nil, "OVERLAY", "GameFontHighlight")
    al:SetPoint("LEFT", parts.auto, "RIGHT", 2, 0)
    al:SetText("Start the next match by itself")

    parts.startBox = CreateFrame("EditBox", nil, win, "InputBoxTemplate")
    parts.startBox:SetSize(70, 22)
    parts.startBox:SetPoint("BOTTOMRIGHT", -22, 16)
    parts.startBox:SetAutoFocus(false)
    parts.startBox:SetNumeric(true)
    parts.startBox:SetMaxLetters(6)
    local function commit(self)
        local n = tonumber(self:GetText())
        if n and n >= 2 then Ref.State().start = n end
        self:SetText(tostring(Ref.State().start))
    end
    parts.startBox:SetScript("OnEnterPressed", function(self) self:ClearFocus() end)
    parts.startBox:SetScript("OnEscapePressed", function(self) self:ClearFocus() end)
    parts.startBox:SetScript("OnEditFocusLost", commit)
    local sl = win:CreateFontString(nil, "OVERLAY", "GameFontHighlight")
    sl:SetPoint("RIGHT", parts.startBox, "LEFT", -10, 0)
    sl:SetText("First roll:")
end

local function toggle()
    if not win then build() end
    win:SetShown(not win:IsShown())
end

SLASH_DEEPRUNDEATHROLL1 = "/dfc"
SLASH_DEEPRUNDEATHROLL2 = "/deeprun"
SlashCmdList.DEEPRUNDEATHROLL = toggle

---------------------------------------------------------------- events
local parseRoll = Ref.RollParser(RANDOM_ROLL_RESULT)
local ev = CreateFrame("Frame")
ev:RegisterEvent("ADDON_LOADED")
ev:SetScript("OnEvent", function(self, event, arg)
    if event == "ADDON_LOADED" then
        if arg ~= ADDON then return end
        self:UnregisterEvent("ADDON_LOADED")
        DeeprunDeathrollDB = DeeprunDeathrollDB or {}
        local db = DeeprunDeathrollDB
        db.start = db.start or 100
        db.channel = CHANNEL_TEXT[db.channel] and db.channel or "AUTO"
        if db.auto == nil then db.auto = true end
        Ref.Init(db)
        self:RegisterEvent("CHAT_MSG_SYSTEM")
        return
    end
    -- Since 12.0 some chat text can be hidden from addons.
    if issecretvalue and issecretvalue(arg) then return end
    local who, value, lo, hi = parseRoll(arg)
    if who then Ref.OnRoll(who, value, lo, hi, GetNormalizedRealmName()) end
end)

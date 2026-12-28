-- Every Rex pane on this server: session, tab, pane label, agent, reported state, block ID,
-- working directory and terminal title. Run by rex-pane-who through `rex do`.
local self_block = rex.args.self or ""

local function block_method(session_id, block_id, method)
  local result = rex.call("block.method", { session_id = session_id, block_id = block_id, method = method })
  return result or {}
end

-- The program that reported a status names the agent; otherwise the foreground program does,
-- unless it is a shell.
local function agent_name(status, foreground)
  if status.app then return status.app end
  local name = foreground.argv0 or foreground.name or ""
  name = name:gsub("^%-", ""):gsub("^.*/", "")
  if name == "" or name == "zsh" or name == "bash" or name == "sh" or name == "fish" or name == "login" then return "" end
  return name
end

local list, err = rex.call("session.list")
if list == nil then error(err, 0) end
local rows = {}
for _, session in ipairs(list.sessions) do
  local attachment, attach_err = rex.call("session.attach", { session_id = session.session_id })
  if attachment == nil then error(attach_err, 0) end
  for _, window in ipairs(attachment.view.windows) do
    for _, layer in ipairs(window.layers) do
      for _, block in ipairs(layer.blocks) do
        local process = block_method(session.session_id, block.block_id, "process")
        local status = (block_method(session.session_id, block.block_id, "program_status").records or {})[1] or {}
        local foreground = process.foreground or {}
        rows[#rows + 1] = {
          self = block.block_id == self_block,
          session = session.label or "",
          tab = window.label or "",
          pane = block.label or "",
          agent = agent_name(status, foreground),
          state = status.state or "",
          block = block.block_id,
          cwd = foreground.cwd or "",
          title = block_method(session.session_id, block.block_id, "title").title or "",
        }
      end
    end
  end
end
return rows

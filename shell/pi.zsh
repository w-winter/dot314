pi() {
  emulate -L zsh
  setopt pipefail
  local agent_dir="$HOME/dot314/agent"
  local record_file="" launch_token="" saved_token="" session_file=""
  local -a args=()

  # Orca and Rex name the pane; extensions/pane-continue records its session under that key.
  local pane_key="${ORCA_PANE_KEY:-${REX_BLOCK:-}}"
  if [[ -n "$pane_key" && -z "${ORCA_PI_STATUS_OWNED:-}" ]]; then
    local pane_hash
    pane_hash=$(print -rn -- "$pane_key" | command shasum -a 256) || return
    pane_hash=${pane_hash%% *}
    record_file="$agent_dir/cache/pane-continue/$pane_hash"
    launch_token=$(command uuidgen) || return
  fi

  while (($#)); do
    case "$1" in
      --)
        args+=("$@")
        break
        ;;
      -c|--continue)
        if [[ -z "$record_file" ]]; then
          args+=("$1")
        else
          if [[ ! -r "$record_file" ]]; then
            print -u2 -- "pi: No saved Pi session for this pane. Start Pi without -c first."
            return 1
          fi
          if ! {
            IFS= read -r -d '' saved_token && IFS= read -r -d '' session_file
          } < "$record_file" || [[ "$session_file" != /* ]]; then
            print -u2 -- "pi: Invalid pane session record: $record_file"
            return 1
          fi
          if [[ ! -f "$session_file" || ! -r "$session_file" ]]; then
            print -u2 -- "pi: The saved Pi session is no longer available: $session_file"
            return 1
          fi
          args+=(--session "$session_file")
        fi
        shift
        ;;
      -r|--resume)
        if (($# > 1)) && [[ "$2" != -* ]]; then
          args+=(--session "$2")
          shift 2
        else
          args+=(--switch-session)
          shift
        fi
        ;;
      --resume=*)
        args+=(--session "${1#--resume=}")
        shift
        ;;
      --provider|--model|--api-key|--system-prompt|--append-system-prompt|\
      --session|--session-id|--fork|--session-dir|--models|--tools|-t|\
      --exclude-tools|-xt|--thinking|--export|--extension|-e|--skill|\
      --prompt-template|--theme|--name|-n|--mode|--use-theme|--tui-mode)
        args+=("$1")
        shift
        if (($#)); then
          args+=("$1")
          shift
        fi
        ;;
      *)
        args+=("$1")
        shift
        ;;
    esac
  done

  PI_CODING_AGENT_DIR="$agent_dir" ORCA_PI_RESUME_TOKEN="$launch_token" command pi "${args[@]}"
  local exit_code=$?

  if [[ -n "$record_file" && -r "$record_file" ]]; then
    if ! {
      IFS= read -r -d '' saved_token && IFS= read -r -d '' session_file
    } < "$record_file"; then
      print -u2 -- "pi: Invalid pane session record: $record_file"
    elif [[ "$saved_token" == "$launch_token" && -f "$session_file" && -r "$session_file" ]]; then
      printf 'Or with `pi -c`\n'
    fi
  fi
  return "$exit_code"
}

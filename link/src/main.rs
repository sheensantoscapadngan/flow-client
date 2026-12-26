#![forbid(unsafe_code)]

fn main() {
    // Exit at once: nothing may wait for a thread that is still reading
    // standard input.
    std::process::exit(flow_link::cli::main());
}

use galaxy_engine::{Tokenizer, Transformer};
use std::env;
use std::fs;
use std::io::{self, Write};

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 4 {
        eprintln!("Usage: verify <checkpoint.bin> <tok512.bin> <prompt> [steps] [temp] [seed]");
        std::process::exit(1);
    }
    let ckpt_bytes = fs::read(&args[1]).expect("read checkpoint");
    let tok_bytes = fs::read(&args[2]).expect("read tokenizer");
    let prompt = &args[3];
    let steps: usize = args.get(4).and_then(|s| s.parse().ok()).unwrap_or(60);
    let temp: f32 = args.get(5).and_then(|s| s.parse().ok()).unwrap_or(0.0);
    let seed: u64 = args.get(6).and_then(|s| s.parse().ok()).unwrap_or(42);

    let mut model = Transformer::from_bytes(&ckpt_bytes).expect("init model");
    let tokenizer = Tokenizer::from_bytes(&tok_bytes, model.config.vocab_size).expect("init tok");
    model.set_rng_seed(seed);

    let prompt_tokens = tokenizer.encode(prompt.as_bytes(), true, false);
    let mut token = prompt_tokens[0];
    let mut out = io::stdout().lock();

    for pos in 0..steps {
        model.forward(token, pos);
        let next = if pos < prompt_tokens.len() - 1 {
            prompt_tokens[pos + 1]
        } else {
            model.sample(temp, 0.9)
        };
        if next == 1 {
            break;
        }
        let piece = tokenizer.decode_bytes(token, next);
        // Match llama2.c safe_printf
        if !(piece.len() == 1 && !(piece[0].is_ascii_graphic() || piece[0].is_ascii_whitespace())) {
            out.write_all(&piece).unwrap();
        }
        token = next;
    }
    writeln!(out).unwrap();
}

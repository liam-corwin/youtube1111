import React, { useState } from 'react';
import { Send, CheckCircle2 } from 'lucide-react';
import toast from 'react-hot-toast';

export function ContactSupport() {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSent, setIsSent] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    
    // Simulate network request
    setTimeout(() => {
      setIsSubmitting(false);
      setIsSent(true);
      toast.success("Message sent successfully");
    }, 1000);
  };

  if (isSent) {
    return (
      <div className="max-w-2xl mx-auto p-8 md:p-12 bg-white dark:bg-[#151921] rounded-xl border border-zinc-200 dark:border-zinc-800 text-center">
        <div className="w-14 h-14 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 rounded-xl flex items-center justify-center mx-auto mb-5 border border-emerald-200 dark:border-emerald-900/50">
          <CheckCircle2 className="w-7 h-7" />
        </div>
        <h2 className="font-display text-2xl font-semibold text-zinc-900 dark:text-zinc-100 mb-2">Message Received</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400 mb-6">Thank you for contacting SoundDock support. We will respond as soon as possible.</p>
        <button
          onClick={() => setIsSent(false)}
          className="px-6 py-2.5 bg-[#E04F26] text-white text-xs font-semibold uppercase tracking-wider rounded-lg hover:bg-[#C83F1A] transition-colors"
        >
          Send Another Message
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto p-6 md:p-8 bg-white dark:bg-[#151921] rounded-xl border border-zinc-200 dark:border-zinc-800">
      <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 mb-2">Contact Support</h1>
      <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-8">Have a question or facing an issue? Fill out the form below and our team will assist you.</p>

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div>
            <label htmlFor="name" className="block text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300 mb-1.5">Name</label>
            <input
              type="text"
              id="name"
              required
              className="w-full px-4 py-2.5 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26] text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 transition-colors"
              placeholder="Your name"
            />
          </div>
          <div>
            <label htmlFor="email" className="block text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300 mb-1.5">Email Address</label>
            <input
              type="email"
              id="email"
              required
              className="w-full px-4 py-2.5 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26] text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 transition-colors"
              placeholder="you@example.com"
            />
          </div>
        </div>

        <div>
          <label htmlFor="subject" className="block text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300 mb-1.5">Subject</label>
          <select
            id="subject"
            className="w-full px-4 py-2.5 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26] text-sm text-zinc-900 dark:text-zinc-100 transition-colors"
          >
            <option>General Inquiry</option>
            <option>Bug Report</option>
            <option>Feature Request</option>
            <option>Account / Access</option>
          </select>
        </div>

        <div>
          <label htmlFor="message" className="block text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-300 mb-1.5">Message</label>
          <textarea
            id="message"
            rows={5}
            required
            className="w-full px-4 py-2.5 bg-[#F6F6F4] dark:bg-[#0D1015] border border-zinc-200 dark:border-zinc-800 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#E04F26]/20 focus:border-[#E04F26] text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 transition-colors resize-none"
            placeholder="How can we help you?"
          ></textarea>
        </div>

        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full px-6 py-3 bg-[#E04F26] hover:bg-[#C83F1A] disabled:opacity-50 text-white text-xs font-semibold uppercase tracking-wider rounded-lg flex items-center justify-center gap-2 transition-colors"
        >
          {isSubmitting ? (
            <>Sending...</>
          ) : (
            <>
              <Send className="w-4 h-4" />
              Send Message
            </>
          )}
        </button>
      </form>
    </div>
  );
}

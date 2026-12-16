<?php

namespace Tests\Feature;

use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class PostTest extends TestCase
{
    use RefreshDatabase;

    public function test_a_published_post_is_listed(): void
    {
        $this->post('/posts', ['title' => 'Hello', 'body' => 'From Laravel'])->assertRedirect('/posts');

        $this->get('/posts')->assertOk()->assertSee('From Laravel');
    }

    public function test_a_post_needs_a_title(): void
    {
        $this->post('/posts', ['body' => 'No title'])->assertSessionHasErrors('title');
    }
}
